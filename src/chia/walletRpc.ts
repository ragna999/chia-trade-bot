import { readFileSync } from "node:fs";
import https from "node:https";
import { URL } from "node:url";
import { z } from "zod";
import { config } from "../config.js";
import { setRequestTimeout } from "../httpTimeout.js";
import { createWalletTlsOptions, type WalletTlsOptions } from "../wallet/tls.js";

const walletInfoSchema = z.object({
  id: z.number().int().safe().nonnegative(),
  name: z.string(),
  type: z.number().int().safe().nonnegative(),
  data: z.string()
}).passthrough();
type WalletInfo = z.infer<typeof walletInfoSchema>;
const basicResponseSchema = z.object({ success: z.boolean(), error: z.string().optional() }).passthrough();
const createOfferResponseSchema = basicResponseSchema.extend({
  offer: z.string().optional(),
  trade_record: z.object({
    offer: z.string().optional(),
    trade_id: z.string().optional()
  }).passthrough().optional()
});

export class ChiaWalletRpc {
  private readonly tls?: WalletTlsOptions;

  constructor(private readonly baseUrl = config.CHIA_WALLET_RPC_URL) {
    if (config.CHIA_WALLET_RPC_CERT && config.CHIA_WALLET_RPC_KEY) {
      this.tls = createWalletTlsOptions({
        baseUrl,
        cert: readFileSync(config.CHIA_WALLET_RPC_CERT),
        key: readFileSync(config.CHIA_WALLET_RPC_KEY),
        ca: config.CHIA_WALLET_RPC_CA ? readFileSync(config.CHIA_WALLET_RPC_CA) : undefined,
        rejectUnauthorized: config.CHIA_WALLET_RPC_REJECT_UNAUTHORIZED,
        providerName: "Chia Wallet"
      });
    }
  }

  isConfigured(): boolean {
    return Boolean(config.CHIA_WALLET_RPC_CERT && config.CHIA_WALLET_RPC_KEY);
  }

  async health(): Promise<boolean> {
    const response = await this.call("/get_sync_status", {}, basicResponseSchema);
    return response.success;
  }

  async getLoggedInFingerprint(): Promise<number | null> {
    const response = await this.call(
      "/get_logged_in_fingerprint",
      {},
      basicResponseSchema.extend({ fingerprint: z.number().int().safe().nullable().optional() })
    );
    if (!response.success) throw new Error(response.error ?? "get_logged_in_fingerprint failed");
    return response.fingerprint ?? null;
  }

  async getWallets(): Promise<WalletInfo[]> {
    const response = await this.call(
      "/get_wallets",
      {},
      basicResponseSchema.extend({ wallets: walletInfoSchema.array() })
    );
    if (!response.success) throw new Error("get_wallets failed");
    return response.wallets;
  }

  async getBalance(walletId: number): Promise<{ confirmed_wallet_balance: number; spendable_balance: number }> {
    const response = await this.call(
      "/get_wallet_balance",
      { wallet_id: walletId },
      basicResponseSchema.extend({
        wallet_balance: z.object({
          confirmed_wallet_balance: z.number().int().safe().nonnegative(),
          spendable_balance: z.number().int().safe().nonnegative()
        }).passthrough()
      })
    );
    if (!response.success) throw new Error(`get_wallet_balance failed for wallet ${walletId}`);
    return response.wallet_balance;
  }

  async getNextAddress(walletId: number, newAddress = false): Promise<string> {
    const response = await this.call(
      "/get_next_address",
      { wallet_id: walletId, new_address: newAddress },
      basicResponseSchema.extend({ address: z.string().min(1).optional() })
    );
    if (!response.success || !response.address) {
      throw new Error(response.error ?? `get_next_address failed for wallet ${walletId}`);
    }
    return response.address;
  }

  async ensureCatWallet(assetId: string): Promise<number> {
    const existing = await this.findCatWallet(assetId);
    if (existing !== undefined) return existing;

    const response = await this.call(
      "/create_wallet_for_existing_cat",
      { asset_id: assetId },
      basicResponseSchema.extend({ wallet_id: z.number().int().safe().nonnegative().optional() })
    );
    if (!response.success || response.wallet_id === undefined) {
      throw new Error(response.error ?? `Could not create CAT wallet for ${assetId}`);
    }
    return response.wallet_id;
  }

  async findCatWallet(assetId: string): Promise<number | undefined> {
    const wallets = await this.getWallets();
    const normalized = assetId.toLowerCase();
    const match = wallets.find((wallet) => wallet.data?.toLowerCase().startsWith(normalized));
    return match?.id;
  }

  async createOfferForIds(offerDict: Record<string, number>, fee: number): Promise<{ offer: string; tradeId?: string }> {
    const response = await this.call(
      "/create_offer_for_ids",
      { offer: offerDict, fee },
      createOfferResponseSchema
    );
    if (!response.success) throw new Error(response.error ?? "create_offer_for_ids failed");
    const offer = response.offer ?? response.trade_record?.offer;
    if (!offer) throw new Error("Wallet RPC did not return an offer string");
    return { offer, tradeId: response.trade_record?.trade_id };
  }

  async cancelOffer(tradeId: string, secure: boolean, fee: number): Promise<void> {
    const response = await this.call("/cancel_offer", { trade_id: tradeId, secure, fee }, basicResponseSchema);
    if (!response.success) throw new Error(response.error ?? "cancel_offer failed");
  }

  private async call<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
    const payload = JSON.stringify(body);
    const url = new URL(path, this.baseUrl);

    return new Promise<T>((resolve, reject) => {
      const request = https.request(
        url,
        {
          method: "POST",
          ...this.tls,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload)
          }
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
              reject(new Error(`Wallet RPC ${path} failed: ${response.statusCode} ${text}`));
              return;
            }
            try {
              const value: unknown = JSON.parse(text);
              const parsed = schema.safeParse(value);
              if (!parsed.success) {
                reject(new Error(`Wallet RPC ${path} returned invalid data: ${formatIssues(parsed.error.issues)}`));
                return;
              }
              resolve(parsed.data);
            } catch (error) {
              reject(error);
            }
          });
        }
      );
      setRequestTimeout(request, `Wallet RPC ${path}`, config.REQUEST_TIMEOUT_MS);
      request.on("error", reject);
      request.write(payload);
      request.end();
    });
  }
}

function formatIssues(issues: z.ZodIssue[]): string {
  return issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`).join("; ");
}
