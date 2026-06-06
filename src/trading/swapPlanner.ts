import { randomBytes } from "node:crypto";
import { config } from "../config.js";
import type { Storage, PendingSwap } from "../storage.js";
import type { TibetApi } from "../tibet/api.js";
import { resolvePair } from "../tibet/pairs.js";
import type { TibetPair, TibetQuote } from "../tibet/types.js";
import {
  applySlippageFloor,
  bpsFromRatio,
  formatUnits,
  MOJOS_PER_XCH,
  parseDecimalToUnits,
  TOKEN_MOJOS_PER_CAT
} from "../units.js";
import type { WalletProvider } from "../wallet/types.js";

export type PlannedSwap = {
  pending: PendingSwap;
  pair: TibetPair;
  quote: TibetQuote;
  receiveText: string;
  inputText: string;
};

export class SwapExecutionAbortedError extends Error {
  constructor(message: string, readonly uncertain = false) {
    super(message);
    this.name = "SwapExecutionAbortedError";
  }
}

export class CreatedOfferSubmissionError extends SwapExecutionAbortedError {
  constructor(message: string) {
    super(message, true);
    this.name = "CreatedOfferSubmissionError";
  }
}

export class SwapPlanner {
  constructor(
    private readonly tibet: TibetApi,
    private readonly wallet: WalletProvider,
    private readonly storage: Storage
  ) {}

  async plan(userId: number, from: string, to: string, amountText: string, save = true): Promise<PlannedSwap> {
    const fromUpper = from.toUpperCase();
    const toUpper = to.toUpperCase();
    const xchIsInput = fromUpper === "XCH";

    if (!xchIsInput && toUpper !== "XCH") {
      throw new Error("MVP only supports XCH <-> token swaps. Token-token needs two-hop routing later.");
    }

    const tokenSymbol = xchIsInput ? to : from;
    const pairs = await this.tibet.getPairs();
    const pair = resolvePair(pairs, tokenSymbol);
    if (pair.liquidity <= 0 || pair.xch_reserve <= 0 || pair.token_reserve <= 0) {
      throw new Error(`Pair ${pair.asset_short_name} has no usable liquidity`);
    }

    const amountIn = xchIsInput
      ? parseDecimalToUnits(amountText, MOJOS_PER_XCH)
      : parseDecimalToUnits(amountText, TOKEN_MOJOS_PER_CAT);

    if (xchIsInput && amountIn > BigInt(config.MAX_XCH_TRADE_MOJOS)) {
      throw new Error(`Trade exceeds MAX_XCH_TRADE_MOJOS`);
    }

    const quote = await this.tibet.getQuote({
      pairId: pair.pair_id,
      amountIn,
      xchIsInput
    });

    const priceImpactBps = bpsFromRatio(quote.price_impact);
    if (priceImpactBps > config.MAX_PRICE_IMPACT_BPS) {
      throw new Error(
        `Price impact ${formatBps(priceImpactBps)} exceeds limit ${formatBps(config.MAX_PRICE_IMPACT_BPS)}`
      );
    }

    assertSafeInteger(quote.amount_out, "quoted amount_out");
    const amountOut = BigInt(quote.amount_out);
    const minAmountOut = applySlippageFloor(amountOut, config.DEFAULT_SLIPPAGE_BPS);
    const now = Math.floor(Date.now() / 1000);
    const pending: PendingSwap = {
      id: randomBytes(4).toString("hex"),
      user_id: userId,
      pair_id: pair.pair_id,
      from_symbol: fromUpper,
      to_symbol: toUpper,
      amount_in: amountIn.toString(),
      quoted_amount_out: amountOut.toString(),
      min_amount_out: minAmountOut.toString(),
      xch_is_input: xchIsInput ? 1 : 0,
      created_at: now,
      expires_at: now + config.QUOTE_TTL_SECONDS,
      status: "pending"
    };

    if (save) {
      this.storage.savePendingSwap(pending);
    }

    return {
      pending,
      pair,
      quote,
      inputText: formatAmount(amountIn, xchIsInput ? "XCH" : pair.asset_short_name),
      receiveText: formatAmount(amountOut, xchIsInput ? pair.asset_short_name : "XCH")
    };
  }

  async execute(
    userId: number,
    id: string,
    options: { shouldContinue?: () => boolean | Promise<boolean> } = {}
  ): Promise<{ success: boolean; message: string; offerId: string }> {
    const pending = this.storage.getPendingSwap(id, userId);
    if (!pending) throw new Error("Pending swap not found");
    if (pending.status !== "pending") throw new Error(`Pending swap is already ${pending.status}`);

    const now = Math.floor(Date.now() / 1000);
    if (pending.expires_at < now) {
      this.storage.updateStatus(id, "expired");
      throw new Error("Quote expired. Run /swap again.");
    }

    if (!this.wallet.isConfigured()) {
      throw new Error("Wallet provider cert/key is not configured.");
    }

    const pairs = await this.tibet.getPairs();
    const pair = pairs.find((candidate) => candidate.pair_id === pending.pair_id);
    if (!pair) throw new Error("Pair disappeared from Tibet API");

    const freshQuote = await this.tibet.getQuote({
      pairId: pending.pair_id,
      amountIn: BigInt(pending.amount_in),
      xchIsInput: pending.xch_is_input === 1
    });

    assertSafeInteger(freshQuote.amount_out, "fresh quoted amount_out");
    if (BigInt(freshQuote.amount_out) < BigInt(pending.min_amount_out)) {
      throw new Error("Fresh quote is below min receive. Run /swap again.");
    }

    const fee = freshQuote.fee ?? config.DEFAULT_TX_FEE_MOJOS;
    const offerParams =
      pending.xch_is_input === 1
        ? {
            offeredAssets: [{ assetId: null, amount: pending.amount_in }],
            requestedAssets: [{ assetId: pair.asset_id, amount: String(freshQuote.amount_out) }],
            fee: String(fee)
          }
        : {
            offeredAssets: [{ assetId: pair.asset_id, amount: pending.amount_in }],
            requestedAssets: [{ assetId: null, amount: String(freshQuote.amount_out) }],
            fee: String(fee)
          };

    if (options.shouldContinue && !(await options.shouldContinue())) {
      this.storage.updateStatus(id, "failed");
      throw new SwapExecutionAbortedError("Swap stopped before wallet offer creation");
    }

    const madeOffer = await this.wallet.makeOffer(offerParams);
    this.storage.markWalletOfferCreated(id, madeOffer.walletOfferId ?? null);
    if (options.shouldContinue && !(await options.shouldContinue())) {
      return this.recoverCreatedOffer(id, madeOffer.walletOfferId, String(fee), "DCA stopped before Tibet submission");
    }

    let response;
    try {
      response = await this.tibet.submitOffer({
        pairId: pending.pair_id,
        offer: madeOffer.offer,
        action: "SWAP"
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.recoverCreatedOffer(id, madeOffer.walletOfferId, String(fee), `Tibet submission failed: ${message}`);
    }

    if (!response.success) {
      return this.recoverCreatedOffer(
        id,
        madeOffer.walletOfferId,
        String(fee),
        `Tibet rejected the offer: ${response.message || "unknown error"}`
      );
    }

    this.storage.markSubmitted(
      id,
      "submitted",
      response.offer_id,
      response.message
    );
    return {
      success: response.success,
      message: response.message,
      offerId: response.offer_id
    };
  }

  private async recoverCreatedOffer(
    pendingSwapId: string,
    walletOfferId: string | undefined,
    fee: string,
    reason: string
  ): Promise<never> {
    let cleanupStatus: "submitted" | "failed" | "unavailable" = "unavailable";
    let cleanupError: string | null = null;

    if (walletOfferId && this.wallet.cancelOffer) {
      try {
        await this.wallet.cancelOffer({ tradeId: walletOfferId, secure: true, fee });
        cleanupStatus = "submitted";
      } catch (error) {
        cleanupStatus = "failed";
        cleanupError = error instanceof Error ? error.message : String(error);
      }
    } else {
      cleanupError = walletOfferId
        ? "Wallet provider does not support offer cancellation"
        : "Wallet RPC did not return an offer ID for cancellation";
    }

    this.storage.markOfferSubmissionUncertain({
      id: pendingSwapId,
      response: reason,
      cleanupStatus,
      cleanupError
    });

    const cleanupMessage =
      cleanupStatus === "submitted"
        ? "Secure cancellation was submitted; verify it in the wallet before retrying."
        : `Automatic cancellation ${cleanupStatus}: ${cleanupError}`;
    throw new CreatedOfferSubmissionError(
      `${reason}. Wallet offer ID: ${walletOfferId ?? "unavailable"}. ${cleanupMessage}`
    );
  }
}

export function formatAmount(amount: bigint, symbol: string): string {
  const units = symbol.toUpperCase() === "XCH" ? MOJOS_PER_XCH : TOKEN_MOJOS_PER_CAT;
  return `${formatUnits(amount, units, symbol.toUpperCase() === "XCH" ? 6 : 3)} ${symbol}`;
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} exceeds JavaScript safe integer range`);
  }
}
