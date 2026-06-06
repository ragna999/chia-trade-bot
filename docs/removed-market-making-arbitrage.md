# Archived Dexie Market Making and Arbitrage Design

Status: removed from the active bot on 2026-06-06.

## Why It Was Removed

The Chia trading ecosystem and relevant order-book depth were too quiet to
justify continuously maintaining market-making offers, rebalance automation,
and cross-venue arbitrage scanning. The active product now focuses on direct
TibetSwap swaps and scheduled DCA.

This document preserves the implementation outline so the features can be
rebuilt if liquidity and incentives improve.

## Previous Market-Making Feature

The implementation targeted the Dexie `XCH/wUSDC.b` incentive pair. It created
regular Chia offers through Sage or Chia Wallet RPC and published them to Dexie
with reward claiming enabled.

Previous commands:

```text
/mm_plan
/mm_quote
/mm_offer sell_xch 0.25
/mm_offer buy_xch 0.725
/mm_confirm <id>
/mm_cancel <id>
/mm_mark_cancelled <id>
/mm_rebalance
/mm_status
```

Behavior and guardrails:

- Semi-automatic flow: preview first, then explicit confirmation.
- Default capital model: 1 XCH split between XCH and wUSDC.b inventory.
- Default offer chunk: 0.25 XCH or its wUSDC.b equivalent.
- Default target spread: 3% from the current Dexie market price.
- Offers beyond 5% were rejected as outside the incentive range.
- Offers beyond 4.75% were marked stale.
- Rebalance kept offers between 1.5% and 4.5% from market.
- Secure wallet cancellation used the Sage wallet offer ID when available,
  falling back to the Dexie trade ID for older records.
- Automatic rebalance was optional and ran on a configurable interval.

The former SQLite table was `market_making_offers`, with schedule-local ID,
user ID, side, offered/requested assets and amounts, target and reference
prices, spread, lifecycle status, Dexie offer ID, wallet offer ID, replacement
ID, submit response, and timestamps. Existing copies of this table are not
dropped by the current application.

## Previous Arbitrage Feature

Two read-only scanners existed. Neither automatically executed arbitrage.

### Dexie Open Offers vs TibetSwap

Previous commands:

```text
/arb_scan [size_xch]
/arb_plan [size_xch]
```

The scanner treated Dexie offers as whole, non-partially-fillable offers. It
constructed bid/ask depth, selected offers up to roughly 5% over the target
size, calculated VWAP, and compared both routes:

```text
Sell XCH on Dexie -> buy XCH on TibetSwap
Sell XCH on TibetSwap -> buy XCH on Dexie
```

Output included selected offer IDs, depth used, venue prices, gross edge,
estimated gross profit, and estimated net profit after a simple two-transaction
XCH fee buffer.

### Dexie Swap vs TibetSwap

Previous commands:

```text
/dexie_quote XCH wUSDC.b 0.25
/arb_swap_scan [size_xch]
```

This used Dexie's `/v1/swap/quote` endpoint and compared both directions with a
TibetSwap quote. Execution was never implemented. Dexie's documented execution
flow required obtaining a quote, creating a matching Chia offer, then posting
that offer to `/v1/swap`.

## External Interfaces Used

Dexie API base:

```text
https://api.dexie.space
```

Relevant endpoints:

```text
GET  /v3/prices/tickers?ticker_id=XCH_wUSDC.b
GET  /v1/offers?offered=...&requested=...&compact=true
GET  /v1/offers/{id}
POST /v1/offers
GET  /v1/swap/quote
```

wUSDC.b asset ID:

```text
fa4a180ac326e67ea289b869e3448256f6af05721f7cf934cb9901baa6b7a99d
```

## Rebuild Checklist

1. Revalidate current Dexie endpoints, response schemas, incentive rules, pair
   ticker, asset ID, and reward-claim semantics against live documentation.
2. Restore a typed Dexie API client with strict response validation and request
   timeouts.
3. Reintroduce market-making storage through an explicit migration; inspect and
   migrate any existing legacy `market_making_offers` table first.
4. Restore wallet offer creation, Dexie submission, status refresh, secure
   cancellation, stale detection, and replacement deduplication.
5. Keep preview/confirmation mandatory until live behavior is proven again.
6. Rebuild scanners as read-only first. Do not add automatic arbitrage without
   atomicity analysis, live validity checks, inventory limits, and failure
   recovery for partially completed routes.
7. Add tests for pricing direction, whole-offer depth selection, fee accounting,
   stale/rebalance boundaries, cancellation identifiers, and API schema drift.
8. Run with a dedicated low-value wallet and verify real fills before enabling
   any background automation.

Historical research also remains in `chia-telegram-trading-bot-report.md`, which
documents the broader Chia Offers and Dexie architecture considered during the
original project research.
