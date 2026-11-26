# Phase 14 Implementation Report — Strategy Portfolio & Robustness Lab

**Date:** 2026-11-26 · **Status: COMPLETE** (acceptance criteria met; limitations listed honestly)

## 1. Repository audit findings

Gate baseline: **104 files / 1924 tests, exit 0** (Phase 13 close); typecheck/lint/build 0. Verified in source: Phase 11 job pattern (`BacktestOptimizationJob` + client-driven 40s chunks), `buildGrid`/`parameterStability` (MAX_COMBINATIONS 120 / MAX_PARAMS 5), `computeAnalytics`/`drawdownSeries`, Phase 13 builder versioning + `compileStrategy`, research `loadDatasetCandles`/`aggregateCandles`. No pre-existing portfolio models — all Phase 14 models are new and additive.

## 2. Existing modules reused

Phase 11 simulator via `executeBacktest` (the ONLY strategy evaluation engine), `buildGrid` + `parameterStability` for training/sensitivity, `drawdownSeries`, Phase 12 `analyzeStructure`/`aggregateCandles`/`loadDatasetCandles`, Phase 13 compiler (+ new `paramOverrides`), Phase 8 calendar (regime label wiring point), design system, rate-limit helpers.

## 3–4. Files

Created: `src/lib/portfolio/{allocation,combine}.ts`, `src/lib/robustness/{walkforward,analysis,rng}.ts`, `src/server/lib/portfolio/executor.ts`, `src/server/actions/{portfolio,robustness}.ts`, `src/components/portfolio/{PortfolioLibraryClient,PortfolioEditorClient,PortfolioDashboardClient,RobustnessListClient,RobustnessReportClient}.tsx`, routes `/app/forex-strategy-portfolio{,/new,/[id]}` + `/app/forex-robustness{,/[id]}`, `tests/portfolio/{engine,integration}.test.ts`, `docs/portfolio/*` + `docs/robustness/*` (13). Modified: `prisma/schema.prisma`, `src/lib/strategy-builder/compile.ts` (paramOverrides), `src/components/shell/nav-items.ts`, `PROGRESS.md`.

## 5. Database changes

STRICTLY ADDITIVE (both DBs, `db:push`): `StrategyPortfolio`, `PortfolioStrategyLink` (frozen version refs), `PortfolioVersion` (immutable composition snapshots), `PortfolioSimulation` (config snapshot + results/trades JSON), `PortfolioJob` (kind/status/progress/cancel/payloadHash — idempotency via QUEUED/RUNNING pre-check; the DB unique constraint was relaxed so completed jobs never block re-running), `WalkForwardExperiment`, `SensitivityExperiment`, `MonteCarloExperiment`, `RobustnessReport`. No destructive migration; existing records untouched.

## 6. Portfolio architecture

Pure engines (allocation/compose/walk-forward/overfit/MC/correlation/regime/attribution) + chunk executor mirroring the Phase 11 job pattern + 5 clients. Composition contract: individual trades ONLY from Phase 11 runs; the combiner re-expresses them in R on ONE shared research account with hard portfolio gates and full rejection logging.

## 7. Allocation methods

EQUAL / FIXED / RISK_BASED / VOL_ADJUSTED (inverse-vol with measured-mean fallback + WARNING — never fabricated) / CUSTOM; over-allocation, missing percents, duplicates rejected; unallocated displayed; research-vs-broker capital clearly labeled.

## 8. Combined simulation capabilities

Overlapping positions on shared equity (R × current balance sizing), symbol/currency concentration caps, margin cap (simplified FX model), daily-loss cap advancing on exits, conflict policies (ALL_SUBJECT_TO_RISK / PRIORITY / LOWEST_INCREMENTAL_RISK — deterministic tie-breaks), 11 rejection reason codes with explanations, equity curve + drawdown + full metrics (Sharpe/Sortino as null below 5 daily observations — honest).

## 9. Walk-forward implementation

ROLLING/ANCHORED windows (OOS non-overlap asserted), per-window: bounded grid training (≤12 combos, catalog-param override paths validated against the frozen version) → deterministic winner → validation recorded but never re-selecting → FROZEN winner on untouched OOS. `SKIPPED_INSUFFICIENT_TRADES` below minTrades; summary = consistency + win-rate/PF stability + net OOS. Integration-tested end-to-end through the real engine.

## 10. Overfitting methodology

Evidence-based score (100 − Σ CONCERN weights) over train/OOS gap, OOS consistency, win-rate/PF/DD instability, param count, neighbor degradation, profit concentration → ROBUST / MODERATELY_ROBUST / FRAGILE / LIKELY_OVERFITTED / INSUFFICIENT_DATA. High PF alone can never produce ROBUST; INSUFFICIENT_DATA hard gates; disclaimer embedded everywhere.

## 11. Monte Carlo methodology

Seeded (mulberry32) resampling of realized R-multiples: RANDOM_SHUFFLE / BOOTSTRAP / BLOCK_BOOTSTRAP; fixed-fraction compounding; p5–p95 percentiles of final equity + max DD, streaks, recovery, DD-limit breach probability, profitable-path share; 100–10k runs; seed reproducibility tested; empty/`<10`-trade samples refused; "NOT guarantees" disclaimer embedded.

## 12. Correlation methodology

Synchronized DAILY returns with pairwise-complete observations (null below minOverlapDays + explicit issue), trade-time overlap with direction splits, entry-day Jaccard, currency/instrument concentration; tested with identical (r≈1), uncorrelated, missing-observation and unequal-range series; §11 rule tested (opposite directions ≠ diversification).

## 13. Portfolio risk controls

Open-risk/daily-loss/concurrent/margin/symbol/currency caps enforced DURING composition (hard, tested); risk snapshot returns decision (ALLOW / ALLOW_WITH_WARNING) + concentration shares + cap-hit counts; strategy settings cannot bypass portfolio gates.

## 14. Performance attribution

Per strategy/instrument/currency/session contributions: net/gross/fees/expectancy/avgR/PF/maxDD/recovery + explicit `UNRELIABLE — N trades` reliability labels; portfolio Sharpe/Sortino only where statistically appropriate; sample size displayed in the dashboard header.

## 15. UI routes & screenshots

`/app/forex-strategy-portfolio` (library) · `/new` (editor: frozen-version selection, per-link config, live allocation validation) · `/[id]` (dashboard: simulation launcher + chunk progress, combined performance with sample size, equity chart, rejected-signal log, correlation matrix, attribution tables, regime table, risk snapshot, Monte Carlo panel, composition) · `/app/forex-robustness` + `/[id]` (18-section report). Responsive; smoke-tested 200 (below). Headless screenshots unavailable in this environment.

## 16. Tests executed — exact results

**42 new tests** (32 pure + 10 integration). Pure: allocation methods + over-allocation/duplicate rejection, chronological combination of overlapping trades, open-risk cap with explanations, PRIORITY and LOWEST_INCREMENTAL_RISK determinism, daily-loss blocking (day reference advances on exits), instrument allow-list rejection, equity/metric consistency, ROLLING/ANCHORED window invariants + OOS non-overlap, INSUFFICIENT_SPAN, deterministic training selection (validation never re-selects), WF summary stability, overfit classes (ROBUST / FRAGILE-OVERFITTED gap / INSUFFICIENT_DATA / concentration / disclaimer), Monte Carlo seed-reproducibility + seed-sensitivity + empty/small rejection + percentile ordering + breach bounds, correlation (identical/uncorrelated/pairwise-complete/below-min-overlap/opposite-direction rule), regime stats with unlabeled honesty, attribution PF + UNRELIABLE labels. Integration: portfolio CRUD with frozen versions, foreign-version rejection, immutable composition versions, **END-TO-END chunked simulation through the Phase 11 engine** (2 strategies → COMPLETED with trades/rejections/perStrategy), idempotent relaunch + cancel, analytics endpoints on a completed sim, **Monte Carlo seed-reproducibility end-to-end**, walk-forward span validation + completion through real engine runs, robustness report build with evidence, cross-user denial matrix (simulate/read/chunk/delete), archive + default-list exclusion. **Full suite: 106 files / 1966 tests, 1966 passed, exit 0** — 1924 baseline + 42, zero regressions.

## 17. Lint, type-check, build

ESLint **0 errors** · tsc **0** · `npm run build` **exit 0** (`✓ Compiled successfully`) · smoke: login 302, `/app/forex-strategy-portfolio` 200, `/app/forex-strategy-portfolio/new` 200, `/app/forex-robustness` 200.

## 18. Known limitations

1. Portfolio P/L is composed from realized R (floating P/L mid-trade not modeled); margin is a simplified FX notional/leverage model.
2. Walk-forward training grid is limited to catalog-param override paths on builder strategies (≤12 combos/window, ≤5 params).
3. Portfolio-level walk-forward (composing per-window portfolios) is not implemented — portfolio classification uses combined simulation evidence only.
4. Monte Carlo risk model is fixed-fraction R sizing (no compounding constraints like margin callouts).
5. `NEWS_DAY` regime label wired through the Phase 8 calendar when events exist for the entry day; datasets without calendar coverage simply don't produce that label.
6. Report export = persisted JSON + browser print (no PDF generation).
7. Chunked jobs require the client to drive the loop (Phase 11 pattern) — closing the tab pauses progress; re-launch resumes idempotently.

## 19. Unimplemented features

None from the spec's mandatory scope; the above limitations are scoped-down aspects of implemented features.

## 20. Manual testing instructions

1. Nav → **Portfolio Lab** → New portfolio → select 2+ builder strategies (frozen versions shown), pick EQUAL allocation, verify the allocation card validates live (try FIXED 70/70 → rejected).
2. Create → open dashboard → pick a dataset + date range → **Run combined simulation** → chunks progress to COMPLETED → metrics/equity/rejections appear.
3. **Compute analytics** → correlation matrix (or honest "insufficient synchronized data"), attribution with reliability labels, regime table, risk snapshot with cap-hit counts.
4. **Monte Carlo** (seed 42) → note percentiles → rerun same seed → identical; different seed → different.
5. **Walk-forward…** → paste a strategy id + version → chunks run train/validation/OOS windows → check the experiment result; build the robustness report → classification + evidence.
6. Library → archive → disappears from default list → unarchive.
7. Confirm Binary Options pages and `/app/forex-backtesting` still work (regression suite covers them).

## 21. Recommended next phase

Phase 15 per `PROGRESS.md`. Candidate follow-ups: portfolio-level walk-forward, strategy clustering from the correlation matrix, deployment-style allocation rebalancing simulation.

**STOP — Phase 14 complete. Awaiting instruction for Phase 15.**
