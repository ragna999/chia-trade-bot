import { z } from "zod";

const finiteNumber = z.number().finite();
const safeInteger = z.number().int().safe();

export const tibetPairSchema = z.object({
  pair_id: z.string().min(1),
  asset_id: z.string().min(1),
  asset_hidden_puzzle_hash: z.string().nullable(),
  asset_name: z.string(),
  asset_short_name: z.string().min(1),
  asset_image_url: z.string().nullable(),
  asset_verified: z.boolean(),
  inverse_fee: safeInteger,
  liquidity_asset_id: z.string().min(1),
  xch_reserve: finiteNumber.nonnegative(),
  token_reserve: finiteNumber.nonnegative(),
  liquidity: finiteNumber.nonnegative(),
  last_coin_id_on_chain: z.string()
}).passthrough();

export const tibetQuoteSchema = z.object({
  amount_in: safeInteger.nonnegative(),
  amount_out: safeInteger.nonnegative(),
  price_warning: z.boolean(),
  price_impact: finiteNumber.nonnegative(),
  fee: safeInteger.nonnegative().nullable(),
  asset_id: z.string().min(1),
  input_reserve: finiteNumber.nonnegative(),
  output_reserve: finiteNumber.nonnegative()
}).passthrough();

export const tibetOfferResponseSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  offer_id: z.string()
}).passthrough();

export type TibetPair = z.infer<typeof tibetPairSchema>;
export type TibetQuote = z.infer<typeof tibetQuoteSchema>;
export type TibetOfferResponse = z.infer<typeof tibetOfferResponseSchema>;
