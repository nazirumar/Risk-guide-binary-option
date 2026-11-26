# Phase 11 Implementation Report — Forex Backtesting & Strategy Performance Lab

**Date:** 2026-11-26 · **Status: COMPLETE** (all acceptance criteria met; no
live-broker execution validation performed or claimed)

## 1. Pre-implementation gate

- Phases 1–10 verified in source; environment restored at turn start.
- **Baseline: 96 files / 1780 tests, exit 0** (the Phase 10 close); typecheck 0,
  lint 0, build 0 before any change.
- Verified dependencies: Phase 3 instrument spec / position sizing
  (`calculatePositionSize` floors DOWN onto the broker grid) / margin, Phase 4
  risk engine, Phase 6 MT5 candles (`Mt5Candle` with spread + tick volume),
  Phase 8 calendar (news blackout source), Phase 10 conventions; **recharts**
  available for charts. No blockers.

## 2–3. Dependencies & data sources

Reused: instrument spec resolution, position sizing engine, FX rate provider,
MT5 historical candle sync, economic calendar, action/ownership/rate-limit
patterns. Sources: MT5 sync copy + CSV upload (uniform validated candle store).

## 4–5. Data import & quality

Two-step CSV import (preview+validate → confirm) with 8 MB/150k caps, column
mapping, row-level error reporting, UTC timestamps; MT5 import copies Phase 6
candles with provenance. Quality report (invalid OHLC, duplicates, ordering,
weekend-tolerant gaps, missing volume/spread, completeness) is stored per
dataset AND recomputed for the actual run window. Checksum rejects duplicate
imports. Gaps are never filled with synthetic candles.

## 6–7. Configuration & strategies

Immutable config snapshots (§6: market/account/strategy/execution/risk/filters,
Zod-validated). Strategy framework with engine-built contexts (candles sliced
to [0..i] — look-ahead impossible, probe-tested) and 5 built-in deterministic
strategies: MA trend (EMA cross), Donchian breakout, range reversal, liquidity
sweep reversal, MSS/BOS confirmation — plus ICT/SMC building blocks (swings
with confirmation windows, BOS/MSS, sweeps, FVG, order blocks, premium/discount,
session levels). Nothing claims an edge. No user code execution (§19).

## 8. Execution simulation (§8)

Chronological; pending orders fill at the NEXT bar's open; SL/TP intrabar with
the **conservative SL-first policy for ambiguous candles** (counted + displayed);
END_OF_DATA force-close disclosed; cost models for spread (FIXED/HISTORICAL/
VARIABLE_ATR — never silently zero), slippage (NONE/FIXED_PIPS/SPREAD_AWARE/
VOLATILITY_ATR), commission (per-lot-round-trip / per-side / % notional) and
swap (nightly approximation, disclosed); quote→account conversions via the
rate provider with missing-rate exclusion.

## 9–10. Sizing & risk (§9/§10)

Phase 3 sizing (floor-down; below-minimum skips with reasons; no-stop rejection
for risk modes); backtest risk gates (daily loss, drawdown halt, open risk,
concurrency, trades/day, consecutive losses, session/weekday, news blackout,
volatility band) — every block recorded as a skipped opportunity; backtest risk
config fully isolated from live settings.

## 11–12. Equity & analytics (§11/§12)

Whole-simulation equity curve (sampled ≤3000 points) with balance/equity/
drawdown; analytics: 20+ core metrics with **null-for-undefined** (Sharpe/
Sortino null under 10 daily observations; profit factor null with no losses),
streaks, frequency, monthly returns, R/P&L distributions, breakdowns
(direction/session/weekday/month/setup/duration), cost summary, diagnostics
(skip reasons, ambiguous count, halt reason) and sample-size warnings.

## 13. Results dashboard

`/app/forex-backtesting/results/[runId]` — summary grid, recharts (equity &
balance, drawdown, monthly returns, R distribution), execution-cost analysis
with full assumption texts, diagnostics, trade table (filters + sort + paging)
and injection-safe CSV export.

## 14. Replay (§14)

`/app/forex-backtesting/replay/[datasetId]` — server sends ONLY candles ≤ the
current index; step forward/back/+10/jump, speed control (1/3/10 bars-per-sec,
pause), optional strategy overlay computed on the visible window, manual
analysis mode; SVG candlestick chart; ownership-checked.

## 15. Comparison & optimization (§15/§16)

Comparison matrix (2–6 runs) with tested fairness warnings (ranges/instruments/
timeframes/balances/costs/sources/risk); no single-metric crowns. Optimization:
bounded grids (≤120 combos — oversized rejected), ≤5 params, chunked execution
(≤12 combos / 40 s per request) with progress + cancellation + resumability,
IS/OOS split with per-combo OOS metrics, parameter-stability flags, and the
five overfitting warnings shown on every job.

## 16–17. Database & APIs

Six additive models (`BacktestDataset`, `BacktestCandle` (unique datasetId+time),
`BacktestRun` (frozen snapshot), `BacktestTrade`, `BacktestEquityPoint`,
`BacktestOptimizationJob`) pushed with `db:push` to BOTH databases — no
destructive migration; Binary Options data untouched. 20+ server actions
(datasets, runs, trades paging, replay, comparison, optimization, exports) —
all `requireUser` + ownership + rate limits; all metrics computed server-side.

## 18. Security controls (§19)

Ownership on every action (cross-user run/trade/dataset/replay/export/delete
denied — tested); upload size + row caps; Zod validation of configs and grids;
rate limits (runs 20/10m, imports 10/10m, optimization 5/h, preview 20/10m);
CSV export cells injection-escaped; no arbitrary code execution; bounded
simulation (60k candles) and bounded optimization.

## 19. Tests — exact results (§20)

58 new tests, all passing:

- `data.test.ts` (12): valid/invalid OHLC, duplicates, ordering, weekend vs
  intraweek gaps, missing volume/spread, checksum dedupe; CSV header/rejection
  errors, MT5 + ISO timestamps, sorting, row-limit, >50%-invalid rejection.
- `simulation.test.ts` (18): next-bar fills, no-look-ahead structural probe,
  determinism, ambiguous SL/TP (conservative SL-first, counted), TP/SL-only
  fills, spread/commission/slippage, min-lot skip, no-stop rejection, concurrent
  cap, drawdown halt, daily loss pause, session/direction filters, trades-per-day;
  analytics (win rate, PF, expectancy, Sharpe-undefined, breakdowns, drawdown
  series from running peak).
- `strategies-optimization.test.ts` (16): indicator warmup semantics, swing
  confirmation windows (no look-ahead), BOS/MSS, sweeps, FVG/OB/premium-discount,
  registry + versioning, per-strategy one-position discipline, determinism;
  grid caps (oversized rejected), expandRange, stability heuristic; replay
  window slicing (no future leak) and backward reconstruction.
- `backtesting-integration.test.ts` (12): CSV import + quality, duplicate
  checksum/name rejection, full end-to-end run (frozen snapshot, persisted
  trades/equity/metrics/assumptions), trade filters + cross-user denials,
  foreign dataset/run access blocked, rename-immutability, injection-safe
  export, comparison warnings, replay isolation, optimization (9-combo grid,
  chunked completion with IS/OOS, stability, oversized rejection, cancellation),
  dataset deletion blocked by runs, safe cleanup.
- **Full suite: 100 files / 1838 tests, 1838 passed, exit 0** — baseline 1780
  - 58; Binary Options, forex risk, journal, analytics, MT5 sync, planner,
    calendar, setup intelligence, monitoring all green (zero regressions).

## 20. Gates

Typecheck **0 errors** · Lint **0 errors** · Build **exit 0** · Full suite
**1838/1838** · Live smoke test of all 7 new routes after dev-server restart
(hub/data/new/results/replay/history/compare/optimization — below).

## 21. Known limitations (honest)

1. No live MT5-terminal or broker execution validation — simulation is tested
   against deterministic synthetic + imported data only.
2. Spread/slippage/swap are estimates; HISTORICAL spread needs the dataset to
   carry the spread column (MT5 candles provide it when synced).
3. Built-in strategies hold one position at a time; multi-position strategies
   are architecturally possible but not exercised by the ship set.
4. Optimization IS/OOS is a single split; walk-forward = multiple jobs with
   sliding splits (documented, not automated).
5. Replay shows simulated entries/exits via the strategy overlay decision, not
   a full event track per bar (planned refinement).
6. Trades-per-day/session checks use UTC; no broker-timezone sessions.

## 22. Files

Created: `src/lib/backtesting/{types,data-quality,indicators,strategies,
simulator,analytics,csv,optimization,index}.ts`, `src/server/lib/backtesting/
{datasets,runner}.ts`, `src/server/actions/backtesting.ts`, 7 routes under
`src/app/app/forex-backtesting/**`, 6 client components
(`BacktestingDataClient`, `BacktestBuilderClient`, `BacktestResultsClient`,
`ReplayClient`, `BacktestHistoryClient`, `OptimizationClient`), 4 test files,
`docs/backtesting/*.md` (10). Modified: `prisma/schema.prisma`,
`src/components/shell/nav-items.ts`, `PROGRESS.md`.

## 23. Acceptance criteria

Previous phases verified ✅ · data management ✅ · safe CSV import ✅ · quality
validation ✅ · builder ✅ · strategy framework + 5 built-ins ✅ · chronological
execution ✅ · no look-ahead (probe-tested) ✅ · spread & costs ✅ · correct
sizing (Phase 3 engine) ✅ · risk limits enforced & recorded ✅ · equity curve
accurate ✅ · analytics tested (undefined ≠ 0) ✅ · results dashboard ✅ ·
replay (future hidden) ✅ · comparison with fairness warnings ✅ · bounded
parameter testing ✅ · history persists (immutable snapshots) ✅ · security
tests ✅ · BO regressions ✅ · safe migrations ✅ · build/lint/typecheck/tests ✅ ·
documentation complete ✅.

**STOP — Phase 11 complete. Awaiting instruction for Phase 12.**
