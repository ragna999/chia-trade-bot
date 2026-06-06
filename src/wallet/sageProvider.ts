import { readFileSync } from "node:fs";
import https from "node:https";
import { URL } from "node:url";
import { z } from "zod";
import { config } from "../config.js";
import { setRequestTimeout } from "../httpTimeout.js";
import type { MadeOffer, MakeOfferParams, WalletAsset, WalletProvider, WalletStatus } from "./types.js";
import { createWalletTlsOptions, type WalletTlsOptions } from "./tls.js";

const sageAmountSchema = z.union([z.string().regex(/^\d+$/), z.number().int().safe().nonnegative()]);
const sageSyncStatusSchema = z.object({
  selectable_balance: sageAmountSchema,
  receive_address: z.string().min(1)
}).passthrough();
const sageTokenRecordSchema = z.object({
  asset_id: z.string().nullable(),
  name: z.string().nullable(),
  ticker: z.string().nullable(),
  balance: sageAmountSchema,
  selectable_balance: sageAmountSchema,
  visible: z.boolean()
}).passthrough();
const sageCatsResponseSchema = z.object({ cats: sageTokenRecordSchema.array() }).passthrough();
const sageMakeOfferResponseSchema = z.object({
  offer: z.string().min(1),
  offer_id: z.string().min(1)
}).passthrough();
const sageBasicResponseSchema = z.object({
  success: z.boolean().optional(),
  error: z.string().optional()
}).passthrough();

export class SageWalletProvider implements WalletProvider {
  private readonly tls?: WalletTlsOptions;

  constructor(private readonly baseUrl = config.SAGE_RPC_URL) {
    if (config.SAGE_RPC_CERT && config.SAGE_RPC_KEY) {
      this.tls = createWalletTlsOptions({
        baseUrl,
        cert: readFileSync(config.SAGE_RPC_CERT),
        key: readFileSync(config.SAGE_RPC_KEY),
        ca: config.SAGE_RPC_CA ? readFileSync(config.SAGE_RPC_CA) : undefined,
        rejectUnauthorized: config.SAGE_RPC_REJECT_UNAUTHORIZED,
        providerName: "Sage"
      });
    }
  }

  isConfigured(): boolean {
    return Boolean(this.tls);
  }

  async getStatus(): Promise<WalletStatus> {
    const [sync, cats] = await Promise.all([
      this.call("/get_sync_status", {}, sageSyncStatusSchema),
      this.call("/get_cats", {}, sageCatsResponseSchema)
    ]);

    return {
      receiveAddress: sync.receive_address,
      spendableBalance: BigInt(String(sync.selectable_balance)),
      assets: cats.cats.map(toWalletAsset)
    };
  }

  async getAssets(): Promise<WalletAsset[]> {
    const cats = await this.call("/get_cats", {}, sageCatsResponseSchema);
    return cats.cats.map(toWalletAsset);
  }

  async makeOffer(params: MakeOfferParams): Promise<MadeOffer> {
    const response = await this.call("/make_offer", {
      requested_assets: params.requestedAssets.map(toSageAsset),
      offered_assets: params.offeredAssets.map(toSageAsset),
      fee: params.fee,
      receive_address: null,
      expires_at_second: null,
      auto_import: true,
      coin_ids: null
    }, sageMakeOfferResponseSchema);
    return {
      offer: response.offer,
      walletOfferId: response.offer_id
    };
  }

  async cancelOffer(params: { tradeId: string; secure: boolean; fee: string }): Promise<void> {
    const response = await this.call("/cancel_offer", {
      offer_id: params.tradeId.replace(/^0x/i, ""),
      fee: params.fee,
      auto_submit: params.secure
    }, sageBasicResponseSchema);
    if (response.success === false) {
      throw new Error(response.error ?? "Sage cancel_offer failed");
    }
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
              reject(new Error(`Sage RPC ${path} failed: ${response.statusCode} ${text}`));
              return;
            }
            try {
              const value: unknown = JSON.parse(text);
              const parsed = schema.safeParse(value);
              if (!parsed.success) {
                reject(new Error(`Sage RPC ${path} returned invalid data: ${formatIssues(parsed.error.issues)}`));
                return;
              }
              resolve(parsed.data);
            } catch (error) {
              reject(error);
            }
          });
        }
      );
      setRequestTimeout(request, `Sage RPC ${path}`, config.REQUEST_TIMEOUT_MS);
      request.on("error", reject);
      request.write(payload);
      request.end();
    });
  }
}

function formatIssues(issues: z.ZodIssue[]): string {
  return issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`).join("; ");
}

function toWalletAsset(cat: z.infer<typeof sageTokenRecordSchema>): WalletAsset {
  return {
    assetId: cat.asset_id,
    name: cat.name ?? cat.ticker ?? "CAT",
    ticker: cat.ticker ?? "CAT",
    balance: String(cat.balance),
    spendableBalance: String(cat.selectable_balance)
  };
}

function toSageAsset(asset: MakeOfferParams["offeredAssets"][number]) {
  return {
    asset_id: asset.assetId,
    hidden_puzzle_hash: asset.hiddenPuzzleHash ?? null,
    amount: asset.amount
  };
}
