import Database from "better-sqlite3";
import { config } from "./config.js";

export type PendingSwap = {
  id: string;
  user_id: number;
  pair_id: string;
  from_symbol: string;
  to_symbol: string;
  amount_in: string;
  quoted_amount_out: string;
  min_amount_out: string;
  xch_is_input: 0 | 1;
  created_at: number;
  expires_at: number;
  status: "pending" | "submitted" | "expired" | "failed" | "uncertain";
  offer_id?: string | null;
  wallet_offer_id?: string | null;
  cleanup_status?: "not_needed" | "submitted" | "failed" | "unavailable" | null;
  cleanup_error?: string | null;
  submit_response?: string | null;
  submitted_at?: number | null;
};

export type DcaScheduleStatus = "pending" | "active" | "paused" | "completed" | "stopped";
export type DcaRunStatus = "running" | "submitted" | "failed" | "aborted" | "uncertain";

export type DcaSchedule = {
  id: string;
  user_id: number;
  pair_id: string;
  asset_id: string;
  token_symbol: string;
  asset_verified: 0 | 1;
  amount_per_run: string;
  total_budget: string;
  spent_budget: string;
  interval_seconds: number;
  next_run_at: number | null;
  consecutive_failures: number;
  status: DcaScheduleStatus;
  created_at: number;
  updated_at: number;
};

export type DcaRun = {
  id: string;
  schedule_id: string;
  user_id: number;
  amount_in: string;
  pending_swap_id: string | null;
  status: DcaRunStatus;
  error: string | null;
  offer_id: string | null;
  created_at: number;
  finished_at: number | null;
};

export class Storage {
  private readonly db: Database.Database;

  constructor(dbPath = config.DB_PATH) {
    this.db = new Database(dbPath);
    this.db.exec(`
      create table if not exists pending_swaps (
        id text primary key,
        user_id integer not null,
        pair_id text not null,
        from_symbol text not null,
        to_symbol text not null,
        amount_in text not null,
        quoted_amount_out text not null,
        min_amount_out text not null,
        xch_is_input integer not null,
        created_at integer not null,
        expires_at integer not null,
        status text not null
      );
    `);
    this.addColumnIfMissing("pending_swaps", "offer_id text");
    this.addColumnIfMissing("pending_swaps", "wallet_offer_id text");
    this.addColumnIfMissing("pending_swaps", "cleanup_status text");
    this.addColumnIfMissing("pending_swaps", "cleanup_error text");
    this.addColumnIfMissing("pending_swaps", "submit_response text");
    this.addColumnIfMissing("pending_swaps", "submitted_at integer");
    this.db.exec(`
      create table if not exists dca_schedules (
        id text primary key,
        user_id integer not null,
        pair_id text not null,
        asset_id text not null,
        token_symbol text not null,
        asset_verified integer not null,
        amount_per_run text not null,
        total_budget text not null,
        spent_budget text not null,
        interval_seconds integer not null,
        next_run_at integer,
        consecutive_failures integer not null,
        status text not null,
        created_at integer not null,
        updated_at integer not null
      );
      create index if not exists dca_schedules_due_idx on dca_schedules(status, next_run_at);

      create table if not exists dca_runs (
        id text primary key,
        schedule_id text not null,
        user_id integer not null,
        amount_in text not null,
        pending_swap_id text,
        status text not null,
        error text,
        offer_id text,
        created_at integer not null,
        finished_at integer,
        foreign key (schedule_id) references dca_schedules(id)
      );
      create index if not exists dca_runs_schedule_idx on dca_runs(schedule_id, created_at desc);
    `);
  }

  savePendingSwap(swap: PendingSwap): void {
    this.db
      .prepare(
        `insert into pending_swaps (
        id, user_id, pair_id, from_symbol, to_symbol, amount_in, quoted_amount_out,
          min_amount_out, xch_is_input, created_at, expires_at, status, offer_id,
          wallet_offer_id, cleanup_status, cleanup_error, submit_response, submitted_at
        ) values (
          @id, @user_id, @pair_id, @from_symbol, @to_symbol, @amount_in, @quoted_amount_out,
          @min_amount_out, @xch_is_input, @created_at, @expires_at, @status, @offer_id,
          @wallet_offer_id, @cleanup_status, @cleanup_error, @submit_response, @submitted_at
        )`
      )
      .run({
        offer_id: null,
        wallet_offer_id: null,
        cleanup_status: null,
        cleanup_error: null,
        submit_response: null,
        submitted_at: null,
        ...swap
      });
  }

  getPendingSwap(id: string, userId: number): PendingSwap | undefined {
    return this.db
      .prepare("select * from pending_swaps where id = ? and user_id = ?")
      .get(id, userId) as PendingSwap | undefined;
  }

  updateStatus(id: string, status: PendingSwap["status"]): void {
    this.db.prepare("update pending_swaps set status = ? where id = ?").run(status, id);
  }

  markWalletOfferCreated(id: string, walletOfferId: string | null): void {
    this.db.prepare("update pending_swaps set wallet_offer_id = ? where id = ?").run(walletOfferId, id);
  }

  markOfferSubmissionUncertain(params: {
    id: string;
    response: string;
    cleanupStatus: NonNullable<PendingSwap["cleanup_status"]>;
    cleanupError?: string | null;
  }): void {
    this.db.prepare(`update pending_swaps set
      status = 'uncertain', submit_response = ?, cleanup_status = ?, cleanup_error = ?
      where id = ?
    `).run(params.response, params.cleanupStatus, params.cleanupError ?? null, params.id);
  }

  markSubmitted(id: string, status: PendingSwap["status"], offerId: string, response: string): void {
    this.db
      .prepare(
        "update pending_swaps set status = ?, offer_id = ?, cleanup_status = 'not_needed', submit_response = ?, submitted_at = ? where id = ?"
      )
      .run(status, offerId, response, Math.floor(Date.now() / 1000), id);
  }

  latestSwaps(userId: number, limit = 5): PendingSwap[] {
    return this.db
      .prepare("select * from pending_swaps where user_id = ? order by created_at desc limit ?")
      .all(userId, limit) as PendingSwap[];
  }

  saveDcaSchedule(schedule: DcaSchedule): void {
    this.db.prepare(`insert into dca_schedules (
      id, user_id, pair_id, asset_id, token_symbol, asset_verified, amount_per_run,
      total_budget, spent_budget, interval_seconds, next_run_at, consecutive_failures,
      status, created_at, updated_at
    ) values (
      @id, @user_id, @pair_id, @asset_id, @token_symbol, @asset_verified, @amount_per_run,
      @total_budget, @spent_budget, @interval_seconds, @next_run_at, @consecutive_failures,
      @status, @created_at, @updated_at
    )`).run(schedule);
  }

  getDcaSchedule(id: string, userId: number): DcaSchedule | undefined {
    return this.db.prepare("select * from dca_schedules where id = ? and user_id = ?").get(id, userId) as
      | DcaSchedule
      | undefined;
  }

  latestDcaSchedules(userId: number, limit = 20): DcaSchedule[] {
    return this.db
      .prepare("select * from dca_schedules where user_id = ? order by created_at desc limit ?")
      .all(userId, limit) as DcaSchedule[];
  }

  dueDcaSchedules(now: number): DcaSchedule[] {
    return this.db
      .prepare("select * from dca_schedules where status = 'active' and next_run_at <= ? order by next_run_at, created_at")
      .all(now) as DcaSchedule[];
  }

  updateDcaScheduleState(params: {
    id: string;
    status: DcaScheduleStatus;
    nextRunAt: number | null;
    spentBudget?: string;
    consecutiveFailures?: number;
  }): void {
    const current = this.db
      .prepare("select spent_budget, consecutive_failures from dca_schedules where id = ?")
      .get(params.id) as { spent_budget: string; consecutive_failures: number } | undefined;
    if (!current) throw new Error(`DCA schedule ${params.id} not found`);
    this.db.prepare(`update dca_schedules set
      status = ?, next_run_at = ?, spent_budget = ?, consecutive_failures = ?, updated_at = ?
      where id = ?
    `).run(
      params.status,
      params.nextRunAt,
      params.spentBudget ?? current.spent_budget,
      params.consecutiveFailures ?? current.consecutive_failures,
      Math.floor(Date.now() / 1000),
      params.id
    );
  }

  saveDcaRun(run: DcaRun): void {
    this.db.prepare(`insert into dca_runs (
      id, schedule_id, user_id, amount_in, pending_swap_id, status, error,
      offer_id, created_at, finished_at
    ) values (
      @id, @schedule_id, @user_id, @amount_in, @pending_swap_id, @status, @error,
      @offer_id, @created_at, @finished_at
    )`).run(run);
  }

  updateDcaRun(params: {
    id: string;
    status: DcaRunStatus;
    pendingSwapId?: string | null;
    error?: string | null;
    offerId?: string | null;
  }): void {
    const finishedAt = params.status === "running" ? null : Math.floor(Date.now() / 1000);
    this.db.prepare(`update dca_runs set
      status = ?, pending_swap_id = coalesce(?, pending_swap_id), error = ?,
      offer_id = coalesce(?, offer_id), finished_at = ?
      where id = ?
    `).run(
      params.status,
      params.pendingSwapId ?? null,
      params.error ?? null,
      params.offerId ?? null,
      finishedAt,
      params.id
    );
  }

  latestDcaRuns(userId: number, scheduleId?: string, limit = 10): DcaRun[] {
    if (scheduleId) {
      return this.db
        .prepare("select * from dca_runs where user_id = ? and schedule_id = ? order by created_at desc limit ?")
        .all(userId, scheduleId, limit) as DcaRun[];
    }
    return this.db
      .prepare("select * from dca_runs where user_id = ? order by created_at desc limit ?")
      .all(userId, limit) as DcaRun[];
  }

  recoverInterruptedDcaRuns(): DcaRun[] {
    const runs = this.db.prepare("select * from dca_runs where status = 'running'").all() as DcaRun[];
    const now = Math.floor(Date.now() / 1000);
    const transaction = this.db.transaction(() => {
      for (const run of runs) {
        this.db
          .prepare("update dca_runs set status = 'uncertain', error = ?, finished_at = ? where id = ?")
          .run("Bot restarted while this run was executing", now, run.id);
        this.db
          .prepare("update dca_schedules set status = 'paused', next_run_at = null, updated_at = ? where id = ? and status = 'active'")
          .run(now, run.schedule_id);
      }
    });
    transaction();
    return runs;
  }

  close(): void {
    this.db.close();
  }

  private addColumnIfMissing(table: string, definition: string): void {
    try {
      this.db.exec(`alter table ${table} add column ${definition}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.toLowerCase().includes("duplicate column")) throw error;
    }
  }
}
