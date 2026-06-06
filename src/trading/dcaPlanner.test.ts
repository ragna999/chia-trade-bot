import assert from "node:assert/strict";
import test from "node:test";

process.env.TELEGRAM_BOT_TOKEN = "test-token";
process.env.ALLOWED_TELEGRAM_USER_IDS = "1";

const { Storage } = await import("../storage.js");
const { SwapPlanner } = await import("./swapPlanner.js");
const { DcaPlanner, formatDcaInterval, parseDcaInterval } = await import("./dcaPlanner.js");
const { resolvePair } = await import("../tibet/pairs.js");

const pair = {
  pair_id: "pair-bepe",
  asset_id: "asset-bepe",
  asset_hidden_puzzle_hash: null,
  asset_name: "BEPE",
  asset_short_name: "BEPE",
  asset_image_url: null,
  asset_verified: true,
  inverse_fee: 993,
  liquidity_asset_id: "liquidity-bepe",
  xch_reserve: 1_000_000_000_000,
  token_reserve: 1_000_000_000,
  liquidity: 1,
  last_coin_id_on_chain: "coin"
};

const unverifiedPair = {
  ...pair,
  pair_id: "pair-fake-bepe",
  asset_id: "asset-fake-bepe",
  asset_name: "Fake BEPE",
  asset_verified: false
};

test("rejects ambiguous token labels and requires exact asset IDs", () => {
  assert.throws(
    () => resolvePair([pair, unverifiedPair], "BEPE"),
    /ambiguous.*full asset ID/is
  );
  assert.throws(
    () => resolvePair([unverifiedPair], "BEPE"),
    /unverified.*full asset ID/is
  );
  assert.equal(resolvePair([unverifiedPair], unverifiedPair.asset_id).pair_id, unverifiedPair.pair_id);
});

test("DCA accepts an unverified pair only through its exact asset ID", async () => {
  const storage = new Storage(":memory:");
  const tibet = {
    getPairs: async () => [unverifiedPair]
  };
  const dca = new DcaPlanner(tibet as never, {} as never, storage);
  try {
    await assert.rejects(() => dca.create(1, "BEPE", "0.001", "20m", "0.1"), /unverified/i);
    const schedule = await dca.create(1, unverifiedPair.asset_id, "0.001", "20m", "0.1");
    assert.equal(schedule.asset_id, unverifiedPair.asset_id);
    assert.equal(schedule.asset_verified, 0);
  } finally {
    storage.close();
  }
});

test("parses and formats configurable DCA intervals", () => {
  assert.equal(parseDcaInterval("1s"), 1);
  assert.equal(parseDcaInterval("20m"), 1_200);
  assert.equal(parseDcaInterval("2h"), 7_200);
  assert.equal(formatDcaInterval(86_400), "1d");
  assert.throws(() => parseDcaInterval("0s"));
  assert.throws(() => parseDcaInterval("20"));
});

test("spends a partial final run and completes at the exact budget", async () => {
  const harness = makeHarness();
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.01", "1h", "0.025");
    harness.dca.confirm(1, schedule.id);
    await waitFor(() => harness.storage.getDcaSchedule(schedule.id, 1)?.spent_budget === "10000000000");

    await forceDue(harness, schedule.id);
    await forceDue(harness, schedule.id);

    const completed = harness.storage.getDcaSchedule(schedule.id, 1)!;
    assert.equal(completed.status, "completed");
    assert.equal(completed.spent_budget, "25000000000");
    assert.deepEqual(harness.offeredAmounts, ["10000000000", "10000000000", "5000000000"]);
  } finally {
    harness.storage.close();
  }
});

test("stop is permanent and prevents activation", async () => {
  const harness = makeHarness();
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.001", "20m", "0.1");
    assert.equal(harness.dca.stop(1, schedule.id).status, "stopped");
    assert.equal(harness.dca.stop(1, schedule.id).status, "stopped");
    assert.throws(() => harness.dca.confirm(1, schedule.id));
    await harness.dca.runDue();
    assert.equal(harness.offeredAmounts.length, 0);
  } finally {
    harness.storage.close();
  }
});

test("stop during a live quote aborts before wallet offer creation", async () => {
  const storage = new Storage(":memory:");
  let releaseQuote!: () => void;
  let quoteStarted!: () => void;
  const quoteGate = new Promise<void>((resolve) => { releaseQuote = resolve; });
  const started = new Promise<void>((resolve) => { quoteStarted = resolve; });
  let walletCalls = 0;
  const tibet = {
    getPairs: async () => [pair],
    getQuote: async ({ amountIn }: { amountIn: bigint }) => {
      quoteStarted();
      await quoteGate;
      return {
        amount_in: Number(amountIn), amount_out: 1_000, price_warning: false,
        price_impact: 0, fee: 0, asset_id: pair.asset_id,
        input_reserve: pair.xch_reserve, output_reserve: pair.token_reserve
      };
    },
    submitOffer: async () => ({ success: true, message: "ok", offer_id: "unexpected" })
  };
  const wallet = {
    isConfigured: () => true,
    getStatus: async () => ({ spendableBalance: 1_000_000_000_000n }),
    makeOffer: async () => {
      walletCalls += 1;
      return { offer: "unexpected" };
    }
  };
  const swaps = new SwapPlanner(tibet as never, wallet as never, storage);
  const dca = new DcaPlanner(tibet as never, swaps, storage);

  try {
    const schedule = await dca.create(1, "BEPE", "0.001", "20m", "0.1");
    dca.confirm(1, schedule.id);
    await started;
    dca.stop(1, schedule.id);
    releaseQuote();
    await waitFor(() => storage.latestDcaRuns(1, schedule.id)[0]?.status === "aborted");

    assert.equal(walletCalls, 0);
    assert.equal(storage.getDcaSchedule(schedule.id, 1)?.status, "stopped");
  } finally {
    storage.close();
  }
});

test("stop remains permanent when a swap was already being submitted", async () => {
  const storage = new Storage(":memory:");
  let releaseSubmit!: () => void;
  let submitStarted!: () => void;
  const submitGate = new Promise<void>((resolve) => { releaseSubmit = resolve; });
  const started = new Promise<void>((resolve) => { submitStarted = resolve; });
  const tibet = {
    getPairs: async () => [pair],
    getQuote: async ({ amountIn }: { amountIn: bigint }) => ({
      amount_in: Number(amountIn), amount_out: 1_000, price_warning: false,
      price_impact: 0, fee: 0, asset_id: pair.asset_id,
      input_reserve: pair.xch_reserve, output_reserve: pair.token_reserve
    }),
    submitOffer: async () => {
      submitStarted();
      await submitGate;
      return { success: true, message: "ok", offer_id: "submitted-after-stop" };
    }
  };
  const wallet = {
    isConfigured: () => true,
    getStatus: async () => ({ spendableBalance: 1_000_000_000_000n }),
    makeOffer: async () => ({ offer: "offer1test", walletOfferId: "wallet-offer" })
  };
  const swaps = new SwapPlanner(tibet as never, wallet as never, storage);
  const dca = new DcaPlanner(tibet as never, swaps, storage);

  try {
    const schedule = await dca.create(1, "BEPE", "0.001", "20m", "0.1");
    dca.confirm(1, schedule.id);
    await started;
    dca.stop(1, schedule.id);
    releaseSubmit();
    await waitFor(() => storage.latestDcaRuns(1, schedule.id)[0]?.status === "submitted");

    const stopped = storage.getDcaSchedule(schedule.id, 1)!;
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.spent_budget, "1000000000");
    assert.equal(stopped.next_run_at, null);
  } finally {
    storage.close();
  }
});

test("pauses after three consecutive execution failures", async () => {
  const harness = makeHarness(true);
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.001", "1h", "0.01");
    harness.dca.confirm(1, schedule.id);
    await waitFor(() => harness.storage.getDcaSchedule(schedule.id, 1)?.consecutive_failures === 1);
    await forceDue(harness, schedule.id);
    await forceDue(harness, schedule.id);

    const paused = harness.storage.getDcaSchedule(schedule.id, 1)!;
    assert.equal(paused.status, "paused");
    assert.equal(paused.consecutive_failures, 3);
    assert.equal(harness.storage.latestDcaRuns(1, schedule.id).length, 3);
  } finally {
    harness.storage.close();
  }
});

test("submit failure cancels the created offer and pauses DCA without retrying", async () => {
  const harness = makeSubmissionFailureHarness(false);
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.001", "1s", "0.01");
    harness.dca.confirm(1, schedule.id);
    await waitFor(() => harness.storage.getDcaSchedule(schedule.id, 1)?.status === "paused");

    const runs = harness.storage.latestDcaRuns(1, schedule.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.status, "uncertain");
    assert.deepEqual(harness.cancelCalls, [{ tradeId: "wallet-created", secure: true, fee: "0" }]);

    const swap = harness.storage.getPendingSwap(runs[0]!.pending_swap_id!, 1)!;
    assert.equal(swap.status, "uncertain");
    assert.equal(swap.wallet_offer_id, "wallet-created");
    assert.equal(swap.cleanup_status, "submitted");

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await harness.dca.runDue();
    assert.equal(harness.submitCalls(), 1);
  } finally {
    harness.storage.close();
  }
});

test("failed cleanup remains uncertain and records the cancellation error", async () => {
  const harness = makeSubmissionFailureHarness(true);
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.001", "1h", "0.01");
    harness.dca.confirm(1, schedule.id);
    await waitFor(() => harness.storage.getDcaSchedule(schedule.id, 1)?.status === "paused");

    const run = harness.storage.latestDcaRuns(1, schedule.id)[0]!;
    const swap = harness.storage.getPendingSwap(run.pending_swap_id!, 1)!;
    assert.equal(run.status, "uncertain");
    assert.equal(swap.cleanup_status, "failed");
    assert.match(swap.cleanup_error ?? "", /cancel RPC failed/);
  } finally {
    harness.storage.close();
  }
});

test("explicit Tibet rejection also cancels the wallet offer and pauses DCA", async () => {
  const harness = makeSubmissionFailureHarness(false, "reject");
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.001", "1h", "0.01");
    harness.dca.confirm(1, schedule.id);
    await waitFor(() => harness.storage.getDcaSchedule(schedule.id, 1)?.status === "paused");

    const run = harness.storage.latestDcaRuns(1, schedule.id)[0]!;
    const swap = harness.storage.getPendingSwap(run.pending_swap_id!, 1)!;
    assert.equal(swap.status, "uncertain");
    assert.equal(swap.cleanup_status, "submitted");
    assert.match(swap.submit_response ?? "", /Tibet rejected the offer/);
  } finally {
    harness.storage.close();
  }
});

test("restart recovery marks running work uncertain and pauses its schedule", async () => {
  const harness = makeHarness();
  try {
    const schedule = await harness.dca.create(1, "BEPE", "0.001", "1h", "0.01");
    harness.storage.updateDcaScheduleState({ id: schedule.id, status: "active", nextRunAt: 0 });
    harness.storage.saveDcaRun({
      id: "run-recovery",
      schedule_id: schedule.id,
      user_id: 1,
      amount_in: "1000000000",
      pending_swap_id: null,
      status: "running",
      error: null,
      offer_id: null,
      created_at: 1,
      finished_at: null
    });

    const recovered = harness.storage.recoverInterruptedDcaRuns();
    assert.equal(recovered.length, 1);
    assert.equal(harness.storage.getDcaSchedule(schedule.id, 1)?.status, "paused");
    assert.equal(harness.storage.latestDcaRuns(1, schedule.id)[0]?.status, "uncertain");
  } finally {
    harness.storage.close();
  }
});

function makeHarness(failOffers = false) {
  const storage = new Storage(":memory:");
  const offeredAmounts: string[] = [];
  const tibet = {
    getPairs: async () => [pair],
    getQuote: async ({ amountIn }: { amountIn: bigint }) => ({
      amount_in: Number(amountIn),
      amount_out: 1_000,
      price_warning: false,
      price_impact: 0,
      fee: 0,
      asset_id: pair.asset_id,
      input_reserve: pair.xch_reserve,
      output_reserve: pair.token_reserve
    }),
    submitOffer: async () => ({ success: true, message: "ok", offer_id: `offer-${offeredAmounts.length}` })
  };
  const wallet = {
    isConfigured: () => true,
    getStatus: async () => ({ spendableBalance: 1_000_000_000_000n }),
    makeOffer: async (params: { offeredAssets: Array<{ amount: string }> }) => {
      if (failOffers) throw new Error("wallet unavailable");
      offeredAmounts.push(params.offeredAssets[0]!.amount);
      return { offer: "offer1test", walletOfferId: `wallet-${offeredAmounts.length}` };
    }
  };
  const swaps = new SwapPlanner(tibet as never, wallet as never, storage);
  const dca = new DcaPlanner(tibet as never, swaps, storage);
  return { storage, dca, offeredAmounts };
}

function makeSubmissionFailureHarness(cancelFails: boolean, submissionMode: "throw" | "reject" = "throw") {
  const storage = new Storage(":memory:");
  const cancelCalls: Array<{ tradeId: string; secure: boolean; fee: string }> = [];
  let submissions = 0;
  const tibet = {
    getPairs: async () => [pair],
    getQuote: async ({ amountIn }: { amountIn: bigint }) => ({
      amount_in: Number(amountIn),
      amount_out: 1_000,
      price_warning: false,
      price_impact: 0,
      fee: 0,
      asset_id: pair.asset_id,
      input_reserve: pair.xch_reserve,
      output_reserve: pair.token_reserve
    }),
    submitOffer: async () => {
      submissions += 1;
      if (submissionMode === "reject") {
        return { success: false, message: "pair state changed", offer_id: "" };
      }
      throw new Error("Tibet connection reset");
    }
  };
  const wallet = {
    isConfigured: () => true,
    getStatus: async () => ({ spendableBalance: 1_000_000_000_000n }),
    makeOffer: async () => ({ offer: "offer1created", walletOfferId: "wallet-created" }),
    cancelOffer: async (params: { tradeId: string; secure: boolean; fee: string }) => {
      cancelCalls.push(params);
      if (cancelFails) throw new Error("cancel RPC failed");
    }
  };
  const swaps = new SwapPlanner(tibet as never, wallet as never, storage);
  const dca = new DcaPlanner(tibet as never, swaps, storage);
  return { storage, dca, cancelCalls, submitCalls: () => submissions };
}

async function forceDue(harness: ReturnType<typeof makeHarness>, scheduleId: string): Promise<void> {
  const current = harness.storage.getDcaSchedule(scheduleId, 1)!;
  harness.storage.updateDcaScheduleState({
    id: scheduleId,
    status: "active",
    nextRunAt: 0,
    consecutiveFailures: current.consecutive_failures
  });
  await harness.dca.runDue();
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for DCA state");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
