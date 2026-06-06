import { randomBytes } from "node:crypto";
import type { DcaRun, DcaSchedule, Storage } from "../storage.js";
import { resolvePair } from "../tibet/pairs.js";
import type { TibetApi } from "../tibet/api.js";
import { formatUnits, MOJOS_PER_XCH, parseDecimalToUnits } from "../units.js";
import { SwapExecutionAbortedError, type SwapPlanner } from "./swapPlanner.js";

export type DcaNotification = {
  userId: number;
  message: string;
};

export class DcaPlanner {
  private running = false;
  private timer?: NodeJS.Timeout;
  private notifier: (notification: DcaNotification) => Promise<void> = async () => {};

  constructor(
    private readonly tibet: TibetApi,
    private readonly swaps: SwapPlanner,
    private readonly storage: Storage
  ) {}

  setNotifier(notifier: (notification: DcaNotification) => Promise<void>): void {
    this.notifier = notifier;
  }

  start(pollMilliseconds = 1_000): void {
    const interrupted = this.storage.recoverInterruptedDcaRuns();
    for (const run of interrupted) {
      void this.notifier({
        userId: run.user_id,
        message: `[DCA Paused]\nSchedule ${run.schedule_id} was interrupted by a restart and requires manual review.`
      });
    }
    this.timer = setInterval(() => void this.runDue(), pollMilliseconds);
    void this.runDue();
  }

  stopScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async create(
    userId: number,
    token: string,
    amountPerRunText: string,
    intervalText: string,
    totalBudgetText: string
  ): Promise<DcaSchedule> {
    const pair = resolvePair(await this.tibet.getPairs(), token);
    if (pair.liquidity <= 0 || pair.xch_reserve <= 0 || pair.token_reserve <= 0) {
      throw new Error(`Pair ${pair.asset_short_name} has no usable liquidity`);
    }

    const amountPerRun = parseDecimalToUnits(amountPerRunText, MOJOS_PER_XCH);
    const totalBudget = parseDecimalToUnits(totalBudgetText, MOJOS_PER_XCH);
    if (amountPerRun <= 0n || totalBudget <= 0n) throw new Error("DCA amounts must be greater than zero");

    const now = Math.floor(Date.now() / 1000);
    const schedule: DcaSchedule = {
      id: randomBytes(4).toString("hex"),
      user_id: userId,
      pair_id: pair.pair_id,
      asset_id: pair.asset_id,
      token_symbol: pair.asset_short_name,
      asset_verified: pair.asset_verified ? 1 : 0,
      amount_per_run: amountPerRun.toString(),
      total_budget: totalBudget.toString(),
      spent_budget: "0",
      interval_seconds: parseDcaInterval(intervalText),
      next_run_at: null,
      consecutive_failures: 0,
      status: "pending",
      created_at: now,
      updated_at: now
    };
    this.storage.saveDcaSchedule(schedule);
    return schedule;
  }

  confirm(userId: number, id: string): DcaSchedule {
    const schedule = this.requireSchedule(userId, id);
    if (schedule.status !== "pending") throw new Error(`DCA schedule is already ${schedule.status}`);
    this.storage.updateDcaScheduleState({
      id,
      status: "active",
      nextRunAt: Math.floor(Date.now() / 1000),
      consecutiveFailures: 0
    });
    void this.runDue();
    return this.requireSchedule(userId, id);
  }

  pause(userId: number, id: string): DcaSchedule {
    const schedule = this.requireSchedule(userId, id);
    if (schedule.status !== "active") throw new Error("Only an active DCA schedule can be paused");
    this.storage.updateDcaScheduleState({ id, status: "paused", nextRunAt: null });
    return this.requireSchedule(userId, id);
  }

  resume(userId: number, id: string): DcaSchedule {
    const schedule = this.requireSchedule(userId, id);
    if (schedule.status !== "paused") throw new Error("Only a paused DCA schedule can be resumed");
    const nextRunAt = Math.floor(Date.now() / 1000) + schedule.interval_seconds;
    this.storage.updateDcaScheduleState({ id, status: "active", nextRunAt, consecutiveFailures: 0 });
    return this.requireSchedule(userId, id);
  }

  stop(userId: number, id: string): DcaSchedule {
    const schedule = this.requireSchedule(userId, id);
    if (schedule.status === "completed") throw new Error("Completed DCA schedules cannot be stopped");
    if (schedule.status !== "stopped") {
      this.storage.updateDcaScheduleState({ id, status: "stopped", nextRunAt: null });
    }
    return this.requireSchedule(userId, id);
  }

  get(userId: number, id: string): DcaSchedule {
    return this.requireSchedule(userId, id);
  }

  list(userId: number): DcaSchedule[] {
    return this.storage.latestDcaSchedules(userId);
  }

  history(userId: number, scheduleId?: string): DcaRun[] {
    if (scheduleId) this.requireSchedule(userId, scheduleId);
    return this.storage.latestDcaRuns(userId, scheduleId);
  }

  async runDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const due = this.storage.dueDcaSchedules(Math.floor(Date.now() / 1000));
      for (const schedule of due) await this.runSchedule(schedule);
    } finally {
      this.running = false;
    }
  }

  private async runSchedule(dueSchedule: DcaSchedule): Promise<void> {
    const schedule = this.storage.getDcaSchedule(dueSchedule.id, dueSchedule.user_id);
    if (!schedule || schedule.status !== "active") return;

    const remaining = BigInt(schedule.total_budget) - BigInt(schedule.spent_budget);
    if (remaining <= 0n) {
      this.storage.updateDcaScheduleState({ id: schedule.id, status: "completed", nextRunAt: null });
      return;
    }
    const amount = remaining < BigInt(schedule.amount_per_run) ? remaining : BigInt(schedule.amount_per_run);
    const run: DcaRun = {
      id: randomBytes(6).toString("hex"),
      schedule_id: schedule.id,
      user_id: schedule.user_id,
      amount_in: amount.toString(),
      pending_swap_id: null,
      status: "running",
      error: null,
      offer_id: null,
      created_at: Math.floor(Date.now() / 1000),
      finished_at: null
    };
    this.storage.saveDcaRun(run);

    try {
      const plan = await this.swaps.plan(
        schedule.user_id,
        "XCH",
        schedule.asset_id,
        formatUnits(amount, MOJOS_PER_XCH, 12)
      );
      this.storage.updateDcaRun({ id: run.id, status: "running", pendingSwapId: plan.pending.id });
      const result = await this.swaps.execute(schedule.user_id, plan.pending.id, {
        shouldContinue: () => this.storage.getDcaSchedule(schedule.id, schedule.user_id)?.status === "active"
      });
      if (!result.success) throw new Error(result.message || "Tibet rejected the DCA swap");

      const spent = BigInt(schedule.spent_budget) + amount;
      const completed = spent >= BigInt(schedule.total_budget);
      const latestSchedule = this.storage.getDcaSchedule(schedule.id, schedule.user_id);
      const finalStatus = completed
        ? "completed"
        : latestSchedule?.status === "stopped"
          ? "stopped"
          : latestSchedule?.status === "paused"
            ? "paused"
            : "active";
      this.storage.updateDcaRun({ id: run.id, status: "submitted", offerId: result.offerId });
      this.storage.updateDcaScheduleState({
        id: schedule.id,
        status: finalStatus,
        nextRunAt: finalStatus === "active" ? Math.floor(Date.now() / 1000) + schedule.interval_seconds : null,
        spentBudget: spent.toString(),
        consecutiveFailures: 0
      });
      await this.notifySafely({
        userId: schedule.user_id,
        message: [
          completed ? "[DCA Completed]" : "[DCA Buy Submitted]",
          `Schedule: ${schedule.id}`,
          `Bought: ${formatUnits(amount, MOJOS_PER_XCH, 12)} XCH -> ${schedule.token_symbol}`,
          `Spent: ${formatUnits(spent, MOJOS_PER_XCH, 12)} / ${formatUnits(BigInt(schedule.total_budget), MOJOS_PER_XCH, 12)} XCH`,
          `Offer: ${result.offerId || "-"}`
        ].join("\n")
      });
    } catch (error) {
      await this.handleRunFailure(schedule, run, error);
    }
  }

  private async handleRunFailure(schedule: DcaSchedule, run: DcaRun, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const current = this.storage.getDcaSchedule(schedule.id, schedule.user_id);
    const aborted = error instanceof SwapExecutionAbortedError && !error.uncertain;
    const uncertain = error instanceof SwapExecutionAbortedError && error.uncertain;

    this.storage.updateDcaRun({
      id: run.id,
      status: uncertain ? "uncertain" : aborted ? "aborted" : "failed",
      error: message
    });

    if (!current || current.status === "stopped") {
      await this.notifySafely({
        userId: schedule.user_id,
        message: `[DCA Stopped]\nSchedule: ${schedule.id}\n${message}`
      });
      return;
    }

    const failures = current.consecutive_failures + 1;
    const shouldPause = uncertain || failures >= 3;
    this.storage.updateDcaScheduleState({
      id: schedule.id,
      status: shouldPause ? "paused" : "active",
      nextRunAt: shouldPause ? null : Math.floor(Date.now() / 1000) + schedule.interval_seconds,
      consecutiveFailures: failures
    });
    await this.notifySafely({
      userId: schedule.user_id,
      message: [
        shouldPause ? "[DCA Paused]" : "[DCA Buy Failed]",
        `Schedule: ${schedule.id}`,
        uncertain ? "Reason: uncertain wallet offer state; manual review required" : `Failure: ${failures}/3`,
        message
      ].join("\n")
    });
  }

  private requireSchedule(userId: number, id: string): DcaSchedule {
    const schedule = this.storage.getDcaSchedule(id, userId);
    if (!schedule) throw new Error("DCA schedule not found");
    return schedule;
  }

  private async notifySafely(notification: DcaNotification): Promise<void> {
    try {
      await this.notifier(notification);
    } catch (error) {
      console.error("DCA notification failed", error);
    }
  }
}

export function parseDcaInterval(input: string): number {
  const match = /^(\d+)([smhd])$/i.exec(input.trim());
  if (!match?.[1] || !match[2]) throw new Error("Interval must use s, m, h, or d, for example 20m");
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Interval must be greater than zero");
  const multiplier = { s: 1, m: 60, h: 3_600, d: 86_400 }[match[2].toLowerCase() as "s" | "m" | "h" | "d"];
  const seconds = value * multiplier;
  if (!Number.isSafeInteger(seconds)) throw new Error("Interval is too large");
  return seconds;
}

export function formatDcaInterval(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}
