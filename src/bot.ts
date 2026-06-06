import { Bot, Context } from "grammy";
import { allowedTelegramUserIds, config } from "./config.js";
import type { SwapPlanner } from "./trading/swapPlanner.js";
import { formatAmount, formatBps } from "./trading/swapPlanner.js";
import { formatDcaInterval, type DcaPlanner } from "./trading/dcaPlanner.js";
import type { TibetApi } from "./tibet/api.js";
import { searchPairs } from "./tibet/pairs.js";
import { formatUnits, MOJOS_PER_XCH, TOKEN_MOJOS_PER_CAT } from "./units.js";
import type { WalletProvider, WalletStatus } from "./wallet/types.js";
import type { Storage } from "./storage.js";
import { formatTokenAmount, section, shortId } from "./format.js";

export function createBot(params: {
  tibet: TibetApi;
  wallet: WalletProvider;
  planner: SwapPlanner;
  dcaPlanner: DcaPlanner;
  storage: Storage;
}): Bot {
  const bot = new Bot(config.TELEGRAM_BOT_TOKEN);

  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId || !allowedTelegramUserIds.has(userId)) {
      await ctx.reply("Unauthorized.");
      return;
    }
    await next();
  });

  bot.command(["start", "help"], async (ctx) => {
    await ctx.reply(formatHelp());
  });

  bot.command("pairs", async (ctx) => {
    await safeReply(ctx, async () => {
      const query = ctx.match.trim();
      const pairs = searchPairs(await params.tibet.getPairs(), query, 10);
      if (pairs.length === 0) return "No pairs found.";
      return pairs
        .map((pair) => {
          const xch = formatUnits(BigInt(Math.trunc(pair.xch_reserve)), MOJOS_PER_XCH, 2);
          const token = formatUnits(BigInt(Math.trunc(pair.token_reserve)), TOKEN_MOJOS_PER_CAT, 2);
          return section(pair.asset_short_name, [
            pair.asset_name,
            `Pair ID: ${pair.pair_id}`,
            `Asset ID: ${pair.asset_id}`,
            `Liquidity: ${xch} XCH / ${token} ${pair.asset_short_name}`,
            `Fee: ${(1000 - pair.inverse_fee) / 10}%`
          ]);
        })
        .join("\n\n");
    });
  });

  bot.command("cats", async (ctx) => {
    await safeReply(ctx, async () => {
      if (!params.wallet.getAssets) return "This wallet provider does not support /cats.";
      const query = ctx.match.trim().toLowerCase();
      const assets = (await params.wallet.getAssets())
        .filter((asset) => {
          if (!query) return true;
          return (
            asset.ticker.toLowerCase().includes(query) ||
            asset.name.toLowerCase().includes(query) ||
            asset.assetId?.toLowerCase().includes(query)
          );
        })
        .slice(0, 15);
      if (assets.length === 0) return "No CATs found in wallet.";
      return assets
        .map((asset) => {
          return section(asset.ticker, [
            asset.name,
            `Spendable: ${asset.spendableBalance}`,
            `Asset: ${shortId(asset.assetId)}`
          ]);
        })
        .join("\n\n");
    });
  });

  bot.command("quote", async (ctx) => {
    await safeReply(ctx, async () => {
      const args = ctx.match.trim().split(/\s+/);
      if (args.length !== 3 || !args[0] || !args[1] || !args[2]) {
        return "Usage: /quote XCH BEPE 0.1";
      }
      const plan = await params.planner.plan(ctx.from!.id, args[0], args[1], args[2], false);
      return section("Quote", [
        `${plan.inputText} -> ${plan.receiveText}`,
        `Pair: ${plan.pair.asset_short_name}`,
        `Price impact: ${formatBps(Math.round(plan.quote.price_impact * 10_000))}`,
        `Fee: ${(1000 - plan.pair.inverse_fee) / 10}%`
      ]);
    });
  });

  bot.command("swap", async (ctx) => {
    await safeReply(ctx, async () => {
      const args = ctx.match.trim().split(/\s+/);
      if (args.length !== 3 || !args[0] || !args[1] || !args[2]) {
        return "Usage: /swap XCH BEPE 0.1";
      }
      const plan = await params.planner.plan(ctx.from!.id, args[0], args[1], args[2]);
      const minReceive =
        plan.pending.xch_is_input === 1
          ? `${formatUnits(BigInt(plan.pending.min_amount_out), TOKEN_MOJOS_PER_CAT, 3)} ${plan.pair.asset_short_name}`
          : `${formatUnits(BigInt(plan.pending.min_amount_out), MOJOS_PER_XCH, 6)} XCH`;
      return section("Swap Preview", [
        `ID: ${plan.pending.id}`,
        `${plan.inputText} -> ${plan.receiveText}`,
        `Min receive: ${minReceive}`,
        `Pair: ${plan.pair.asset_short_name} (${plan.pair.asset_verified ? "verified" : "unverified"})`,
        `Asset ID: ${plan.pair.asset_id}`,
        `Pair ID: ${plan.pair.pair_id}`,
        `Price impact: ${formatBps(Math.round(plan.quote.price_impact * 10_000))}`,
        `Slippage: ${formatBps(config.DEFAULT_SLIPPAGE_BPS)}`,
        `Expires in: ${config.QUOTE_TTL_SECONDS}s`,
        "",
        `Confirm with: /confirm ${plan.pending.id}`
      ]);
    });
  });

  bot.command("confirm", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = ctx.match.trim();
      if (!/^[0-9a-f]{8}$/i.test(id)) return "Usage: /confirm <id>";
      const result = await params.planner.execute(ctx.from!.id, id);
      return section(result.success ? "Swap Submitted" : "Swap Failed", [
        `Confirmation ID: ${id}`,
        `Offer ID: ${result.offerId || "-"}`,
        `Tibet: ${parseTibetStatus(result.message)}`
      ]);
    });
  });

  bot.command("status", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = ctx.match.trim();
      if (!/^[0-9a-f]{8}$/i.test(id)) return "Usage: /status <id>";
      const swap = params.storage.getPendingSwap(id, ctx.from!.id);
      if (!swap) return "Swap not found.";
      return formatSwapStatus(swap);
    });
  });

  bot.command("history", async (ctx) => {
    await safeReply(ctx, async () => {
      const swaps = params.storage.latestSwaps(ctx.from!.id, 5);
      if (swaps.length === 0) return "No swaps yet.";
      return swaps.map(formatSwapStatus).join("\n\n");
    });
  });

  bot.command("dca_create", async (ctx) => {
    await safeReply(ctx, async () => {
      const args = ctx.match.trim().split(/\s+/);
      if (args.length !== 4 || !args[0] || !args[1] || !args[2] || !args[3]) {
        return "Usage: /dca_create <token> <xch_per_run> <interval> <total_budget>";
      }
      const schedule = await params.dcaPlanner.create(ctx.from!.id, args[0], args[1], args[2], args[3]);
      return section("DCA Preview", [
        `ID: ${schedule.id}`,
        `Buy: ${formatXchMojos(schedule.amount_per_run)} -> ${schedule.token_symbol}`,
        `Pair: ${schedule.token_symbol} (${schedule.asset_verified ? "verified" : "unverified"})`,
        `Asset ID: ${schedule.asset_id}`,
        `Pair ID: ${schedule.pair_id}`,
        `Interval: ${formatDcaInterval(schedule.interval_seconds)}`,
        `Total budget: ${formatXchMojos(schedule.total_budget)}`,
        "Transaction fees are outside the budget.",
        "The first buy runs immediately after confirmation.",
        "",
        `Confirm with: /dca_confirm ${schedule.id}`,
        `Emergency stop: /dca_stop ${schedule.id}`
      ]);
    });
  });

  bot.command("dca_confirm", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = parseDcaId(ctx.match.trim(), "dca_confirm");
      const schedule = params.dcaPlanner.confirm(ctx.from!.id, id);
      return section("DCA Activated", [
        `ID: ${schedule.id}`,
        `Token: ${schedule.token_symbol}`,
        `Interval: ${formatDcaInterval(schedule.interval_seconds)}`,
        "First buy queued now.",
        `Stop with: /dca_stop ${schedule.id}`
      ]);
    });
  });

  bot.command("dca_list", async (ctx) => {
    await safeReply(ctx, async () => {
      const schedules = params.dcaPlanner.list(ctx.from!.id);
      if (schedules.length === 0) return "No DCA schedules.";
      return schedules.map(formatDcaSchedule).join("\n\n");
    });
  });

  bot.command("dca_status", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = parseDcaId(ctx.match.trim(), "dca_status");
      return formatDcaSchedule(params.dcaPlanner.get(ctx.from!.id, id));
    });
  });

  bot.command("dca_pause", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = parseDcaId(ctx.match.trim(), "dca_pause");
      return formatDcaSchedule(params.dcaPlanner.pause(ctx.from!.id, id));
    });
  });

  bot.command("dca_resume", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = parseDcaId(ctx.match.trim(), "dca_resume");
      return formatDcaSchedule(params.dcaPlanner.resume(ctx.from!.id, id));
    });
  });

  bot.command("dca_stop", async (ctx) => {
    await safeReply(ctx, async () => {
      const id = parseDcaId(ctx.match.trim(), "dca_stop");
      const schedule = params.dcaPlanner.stop(ctx.from!.id, id);
      return section("DCA Stopped", [
        `ID: ${schedule.id}`,
        "No future purchases will run.",
        "A swap already submitted to Tibet may still complete."
      ]);
    });
  });

  bot.command("dca_history", async (ctx) => {
    await safeReply(ctx, async () => {
      const rawId = ctx.match.trim();
      const id = rawId ? parseDcaId(rawId, "dca_history") : undefined;
      const runs = params.dcaPlanner.history(ctx.from!.id, id);
      if (runs.length === 0) return "No DCA runs yet.";
      return runs.map((run) => section(`DCA Run ${run.id}`, [
        `Schedule: ${run.schedule_id}`,
        `Status: ${run.status}`,
        `Amount: ${formatXchMojos(run.amount_in)}`,
        run.offer_id ? `Offer: ${run.offer_id}` : null,
        run.error ? `Error: ${run.error}` : null
      ])).join("\n\n");
    });
  });

  bot.command("balance", async (ctx) => {
    await safeReply(ctx, async () => {
      if (!params.wallet.isConfigured()) return "Wallet provider cert/key is not configured.";
      const status = await params.wallet.getStatus();
      return section("Balance", [
        status.confirmedBalance !== undefined
          ? `XCH confirmed: ${formatUnits(status.confirmedBalance, MOJOS_PER_XCH, 6)}`
          : null,
        `XCH spendable: ${formatUnits(status.spendableBalance, MOJOS_PER_XCH, 6)}`
      ]);
    });
  });

  bot.command("wallet", async (ctx) => {
    await safeReply(ctx, async () => {
      if (!params.wallet.isConfigured()) return "Wallet provider cert/key is not configured.";
      const status = await params.wallet.getStatus();
      const walletSummary = section("Wallet", [
        `Provider: ${config.WALLET_PROVIDER}`,
        status.fingerprint !== undefined ? `Fingerprint: ${status.fingerprint ?? "none"}` : null,
        status.receiveAddress ? "Receive address:" : null,
        status.receiveAddress ?? null
      ]);
      const xchBalance = section("XCH Balance", [
        status.confirmedBalance !== undefined
          ? `Confirmed: ${formatUnits(status.confirmedBalance, MOJOS_PER_XCH, 6)} XCH`
          : null,
        `Spendable: ${formatUnits(status.spendableBalance, MOJOS_PER_XCH, 6)} XCH`
      ]);
      const assetSummary = formatWalletAssets(status.assets);
      const providerDetails = status.rawLines?.length
        ? section("Wallet Records", status.rawLines.slice(0, 10))
        : null;
      return [walletSummary, xchBalance, assetSummary, providerDetails].filter(Boolean).join("\n\n");
    });
  });

  bot.catch((error) => {
    console.error("Bot error", error);
  });

  return bot;
}

async function safeReply(ctx: Context, fn: () => Promise<string>): Promise<void> {
  try {
    await ctx.reply(await fn());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await ctx.reply(`Error: ${message}`);
  }
}

function parseTibetStatus(message: string): string {
  try {
    const parsed = JSON.parse(message) as { status?: string; success?: boolean; message?: string };
    const status = parsed.status ?? (parsed.success ? "SUCCESS" : "UNKNOWN");
    return parsed.message ? `${status} - ${parsed.message}` : status;
  } catch {
    return message.slice(0, 500);
  }
}

type StoredSwap = ReturnType<Storage["latestSwaps"]>[number];

function formatSwapStatus(swap: StoredSwap): string {
  const xchIsInput = swap.xch_is_input === 1;
  const inputSymbol = swap.from_symbol;
  const outputSymbol = swap.to_symbol;
  const input = formatTokenAmount(swap.amount_in, inputSymbol);
  const quoted = formatTokenAmount(swap.quoted_amount_out, outputSymbol);
  const min = formatTokenAmount(swap.min_amount_out, outputSymbol);
  const lines = section(`Swap ${swap.id}`, [
    `Status: ${swap.status}`,
    `${input} -> ${quoted}`,
    `Min receive: ${min}`,
    swap.offer_id ? `Offer ID: ${swap.offer_id}` : null,
    swap.wallet_offer_id ? `Wallet offer ID: ${swap.wallet_offer_id}` : null,
    swap.cleanup_status ? `Cleanup: ${swap.cleanup_status}` : null,
    swap.cleanup_error ? `Cleanup error: ${swap.cleanup_error}` : null,
    swap.submit_response ? `Tibet: ${parseTibetStatus(swap.submit_response)}` : null,
    xchIsInput ? null : `Sell: ${swap.from_symbol}`
  ]);
  return lines;
}

type StoredDcaSchedule = ReturnType<Storage["latestDcaSchedules"]>[number];

function formatDcaSchedule(schedule: StoredDcaSchedule): string {
  return section(`DCA ${schedule.id}`, [
    `Status: ${schedule.status}`,
    `Token: ${schedule.token_symbol} (${schedule.asset_verified ? "verified" : "unverified"})`,
    `Asset ID: ${schedule.asset_id}`,
    `Pair ID: ${schedule.pair_id}`,
    `Per run: ${formatXchMojos(schedule.amount_per_run)}`,
    `Spent: ${formatXchMojos(schedule.spent_budget)} / ${formatXchMojos(schedule.total_budget)}`,
    `Interval: ${formatDcaInterval(schedule.interval_seconds)}`,
    `Consecutive failures: ${schedule.consecutive_failures}`,
    schedule.next_run_at ? `Next run: ${new Date(schedule.next_run_at * 1000).toISOString()}` : null
  ]);
}

function formatXchMojos(value: string): string {
  return `${formatUnits(BigInt(value), MOJOS_PER_XCH, 12)} XCH`;
}

function parseDcaId(value: string, command: string): string {
  if (!/^[0-9a-f]{8}$/i.test(value)) throw new Error(`Usage: /${command} <id>`);
  return value;
}

function formatWalletAssets(assets: WalletStatus["assets"]): string | null {
  if (!assets) return null;
  const nonZero = assets
    .filter((asset) => BigInt(asset.balance) > 0n || BigInt(asset.spendableBalance) > 0n)
    .sort((left, right) => compareBigInt(BigInt(right.spendableBalance), BigInt(left.spendableBalance)));
  if (nonZero.length === 0) return section("CAT Balances", ["No CAT balance."]);

  const shown = nonZero.slice(0, 10);
  return section("CAT Balances", [
    ...shown.map((asset) => {
      const amount = formatUnits(BigInt(asset.spendableBalance), TOKEN_MOJOS_PER_CAT, 3);
      return `${asset.ticker}: ${amount}`;
    }),
    nonZero.length > shown.length ? `+ ${nonZero.length - shown.length} more (use /cats)` : null
  ]);
}

function compareBigInt(left: bigint, right: bigint): number {
  return left > right ? 1 : left < right ? -1 : 0;
}

function formatHelp(): string {
  return [
    section("TibetSwap Bot", [
      `Wallet provider: ${config.WALLET_PROVIDER}`,
      "Manual swaps and automatic DCA through TibetSwap."
    ]),
    section("Wallet & Market", [
      "/wallet - wallet status, address, balance, and CATs",
      "/balance - XCH balance",
      "/cats [search] - CAT assets in the wallet",
      "/pairs [search] - TibetSwap pairs"
    ]),
    section("Manual Swap", [
      "/quote <from> <to> <amount> - preview a quote",
      "/swap <from> <to> <amount> - create swap preview",
      "/confirm <id> - submit a previewed swap",
      "/status <id> - inspect one swap",
      "/history - show recent swaps"
    ]),
    section("Automatic DCA", [
      "/dca_create <token> <xch_per_run> <interval> <budget>",
      "/dca_confirm <id> - activate a DCA schedule",
      "/dca_list - list DCA schedules",
      "/dca_status <id> - inspect one schedule",
      "/dca_pause <id> - temporarily pause purchases",
      "/dca_resume <id> - resume a paused schedule",
      "/dca_stop <id> - permanently stop future purchases",
      "/dca_history [id] - show DCA run history"
    ]),
    section("Examples", [
      "/quote XCH BEPE 0.1",
      "/swap BEPE XCH 10",
      "/dca_create BEPE 0.001 20m 0.1"
    ]),
    "Use /help to show this message again."
  ].join("\n\n");
}
