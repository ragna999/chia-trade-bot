import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  ALLOWED_TELEGRAM_USER_IDS: z.string().min(1),
  WALLET_PROVIDER: z.enum(["chia", "sage"]).default("sage"),
  TIBET_API_BASE: z.string().url().default("https://api.v2.tibetswap.io"),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  DEFAULT_SLIPPAGE_BPS: z.coerce.number().int().min(1).max(5000).default(100),
  MAX_PRICE_IMPACT_BPS: z.coerce.number().int().min(1).max(10000).default(500),
  QUOTE_TTL_SECONDS: z.coerce.number().int().min(10).max(300).default(45),
  DEFAULT_TX_FEE_MOJOS: z.coerce.number().int().min(0).default(10_000_000),
  MAX_XCH_TRADE_MOJOS: z.coerce.number().int().min(1).default(1_000_000_000_000),
  CHIA_WALLET_RPC_URL: z.string().url().default("https://127.0.0.1:9256"),
  CHIA_WALLET_RPC_CERT: z.string().optional().default(""),
  CHIA_WALLET_RPC_KEY: z.string().optional().default(""),
  CHIA_WALLET_RPC_CA: z.string().optional().default(""),
  CHIA_WALLET_RPC_REJECT_UNAUTHORIZED: z
    .string()
    .optional()
    .default("true")
    .transform((value) => value.toLowerCase() === "true"),
  SAGE_RPC_URL: z.string().url().default("https://127.0.0.1:9257"),
  SAGE_RPC_CERT: z.string().optional().default(""),
  SAGE_RPC_KEY: z.string().optional().default(""),
  SAGE_RPC_CA: z.string().optional().default(""),
  SAGE_RPC_REJECT_UNAUTHORIZED: z
    .string()
    .optional()
    .default("true")
    .transform((value) => value.toLowerCase() === "true"),
  DB_PATH: z.string().min(1).default("./bot.sqlite")
});

export const config = envSchema.parse(process.env);

export const allowedTelegramUserIds = new Set(
  config.ALLOWED_TELEGRAM_USER_IDS.split(",")
    .map((id) => Number(id.trim()))
    .filter(Number.isSafeInteger)
);

if (allowedTelegramUserIds.size === 0) {
  throw new Error("ALLOWED_TELEGRAM_USER_IDS must contain at least one numeric Telegram user id");
}
