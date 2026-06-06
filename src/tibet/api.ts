import { config } from "../config.js";
import type { z } from "zod";
import {
  tibetOfferResponseSchema,
  tibetPairSchema,
  tibetQuoteSchema,
  type TibetOfferResponse,
  type TibetPair,
  type TibetQuote
} from "./types.js";

export class TibetApi {
  private pairsCache: { timestamp: number; pairs: TibetPair[] } | null = null;

  constructor(private readonly baseUrl = process.env.TIBET_API_BASE ?? "https://api.v2.tibetswap.io") {}

  async getPairs(): Promise<TibetPair[]> {
    const now = Date.now();
    if (this.pairsCache && now - this.pairsCache.timestamp < 30_000) {
      return this.pairsCache.pairs;
    }

    const allPairs: TibetPair[] = [];
    const limit = 100;

    for (let skip = 0; ; skip += limit) {
      const page = await this.getJson(`/pairs?skip=${skip}&limit=${limit}`, tibetPairSchema.array());
      allPairs.push(...page);
      if (page.length < limit) break;
    }

    this.pairsCache = { timestamp: now, pairs: allPairs };
    return allPairs;
  }

  async getQuote(params: {
    pairId: string;
    amountIn?: bigint;
    amountOut?: bigint;
    xchIsInput: boolean;
    estimateFee?: boolean;
  }): Promise<TibetQuote> {
    const query = new URLSearchParams({
      xch_is_input: String(params.xchIsInput),
      estimate_fee: String(params.estimateFee ?? false)
    });
    if (params.amountIn !== undefined) query.set("amount_in", params.amountIn.toString());
    if (params.amountOut !== undefined) query.set("amount_out", params.amountOut.toString());
    return this.getJson(`/quote/${params.pairId}?${query.toString()}`, tibetQuoteSchema);
  }

  async submitOffer(params: {
    pairId: string;
    offer: string;
    action: "SWAP";
  }): Promise<TibetOfferResponse> {
    return this.postJson(`/offer/${params.pairId}`, {
      offer: params.offer,
      action: params.action,
      total_donation_amount: 0,
      donation_addresses: [],
      donation_weights: []
    }, tibetOfferResponseSchema);
  }

  private async getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(config.REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      throw new Error(`Tibet API fetch failed for ${path}: ${formatFetchError(error)}`);
    }
    if (!response.ok) {
      throw new Error(`Tibet API GET ${path} failed: ${response.status} ${await response.text()}`);
    }
    return parseApiResponse(path, await response.json(), schema);
  }

  private async postJson<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json"
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      throw new Error(`Tibet API fetch failed for ${path}: ${formatFetchError(error)}`);
    }
    if (!response.ok) {
      throw new Error(`Tibet API POST ${path} failed: ${response.status} ${await response.text()}`);
    }
    return parseApiResponse(path, await response.json(), schema);
  }
}

function parseApiResponse<T>(path: string, value: unknown, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Tibet API ${path} returned invalid data: ${parsed.error.issues.map(formatIssue).join("; ")}`);
  }
  return parsed.data;
}

function formatIssue(issue: z.ZodIssue): string {
  return `${issue.path.join(".") || "response"}: ${issue.message}`;
}

function formatFetchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return `request timed out after ${config.REQUEST_TIMEOUT_MS}ms`;
  }
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.message}${cause}`;
}
