# Phase 17 Implementation Report — Forex Market Scanner & Multi-Pair Watchlist

**Date:** 2026-11-29  
**Scope:** active multi-market Phase 17 only (distinct from the older binary-options phase also numbered 17).  
**Status:** PASS — all requested Phase 17 implementation, documentation, unit tests, lint, typecheck, and production build gates completed.  
**Repository state:** implementation is uncommitted; no push after the initial pull.

## 24-item implementation report

1. **Source sync — PASS.** Pulled `origin` with `git pull --ff-only` (HEAD `66d8f40`) and installed locked dependencies with `bun install --frozen-lockfile`.

2. **Mandatory blueprint/report review — PASS.** Read the Phase 1 architecture blueprint and Phase 2–16 reports before implementation. Three read-only audits (docs/reports, schema/UI/API conventions, market/strategy engines) completed without modifying files.

3. **Repository and module verification — PASS.** Verified the existing modules to reuse: unified market data, strategy builder, setup intelligence, research engines, calendar/news risk, forex risk engine, monitoring/notification conventions, and backtesting/replay helpers.

4. **Baseline verification — PASS with documented exceptions.** Baseline unit subset (DB-backed suites excluded) passed **80 files / 1650 tests, exit 0** (`unit-tests-2.log`). Baseline typecheck had only two pre-existing archived-script errors for the Linux-only absolute `postgres` import. Full integration tests were intentionally not run because they wipe all tables in the `.env` Neon database.

5. **Dependency audit — PASS.** No new runtime dependency was introduced. Zod, Prisma, decimal.js, Next.js 16, and existing market/strategy engines were sufficient. Prisma Client was regenerated after the schema addition.

6. **Database change — PASS (additive).** Added 11 scanner models in `prisma/schema.prisma`: `ScannerConfiguration`, `ScannerWatchlist`, `ScannerWatchlistInstrument`, `ScannerJob`, `ScannerEvaluation`, `ScannerCandidate`, `ScannerCandidateEvidence`, `ScannerCandidateLifecycleEvent`, `ScannerAlert`, `ScannerCandidateOutcome`, `ScannerSavedView`. `prisma validate` passed; `bun run db:push` reported `DROPS=0`, `CREATES=86` (`scanner-db-push.log`). No migration was introduced.

7. **Pure contract and bounded defaults — PASS.** `src/lib/scanner/types.ts` and `defaults.ts` define browser-safe contracts, bounded limits, strategy/session vocabularies, and all-off-by-default options.

8. **Identity, normalization, and dedupe — PASS.** `identity.ts` and `filters.ts` provide stable hashes, owner-aware candidate/evaluation/job/alert keys, symbol/timeframe/profile normalization, and concentration groups.

9. **Transparent scoring — PASS.** `scoring.ts` exposes per-category raw/weighted contributions, correlated-evidence de-duplication, conflict/missing/hard-block lists, and explicit hard gates before score promotion. Scores are never probabilities.

10. **Ranking and concentration control — PASS.** `ranking.ts` excludes ineligible risk/data states, applies configurable bonuses, penalizes over-concentration, and uses stable tie-breaks.

11. **Lifecycle, trade plan, and analytics — PASS.** `lifecycle.ts`, `plan.ts`, and `analytics.ts` implement candidate states, expiry/invalidation, documented plan assumptions (no position size), and aggregate metrics.

12. **Market-data reuse and no-lookahead loading — PASS.** `market.ts` reads precomputed unified-store candles through `MarketDataService` in web mode only; it clips to the last completed candle boundary, marks stale/incomplete data unusable, and never constructs a provider in a request path.

13. **Strategy-engine reuse — PASS.** `strategy.ts` maps built-in profiles to existing strategy-builder templates, resolves `CUSTOM` only from the user's immutable `BuilderStrategyVersion`, evaluates both directions with an explicit `endIndex`, and stamps a definition hash.

14. **Research and setup-intelligence reuse — PASS.** `research.ts` derives as-of structure, liquidity, FVG, order-block, and dealing-range evidence from completed candles. Setup intelligence supplies profiles and provenance/data-quality evidence; no structure or liquidity level is invented.

15. **Calendar/news risk reuse — PASS.** `evaluateNewsRiskForInstrument` drives the news gate. Missing or unavailable calendar data becomes `INSUFFICIENT_DATA`, never `ALLOW`.

16. **Forex risk-engine reuse — PASS.** `risk.ts` calls the authoritative `evaluateForexTradeRisk`. Missing owned account, missing entry, failed evaluation, `BLOCK`, or `INSUFFICIENT_DATA` cannot be promoted to `READY`.

17. **Watchlist and configuration actions — PASS.** `src/server/actions/forex-scanner.ts` provides ownership-scoped CRUD, per-instrument pinning/enabled/strategies/timeframes, Zod validation, and rate limits.

18. **Queue and scheduler — PASS.** `queue.ts` provides deduplicated jobs, stale-job recovery, bounded claiming, and `processScannerQueue`. `POST /api/cron/forex-scanner` is `CRON_SECRET`-gated via Bearer token, `x-cron-secret`, `?secret=`, or `?token=`.

19. **Alerts — PASS.** `alerts.ts` implements opt-in, in-app-only alerts with stable dedupe keys, cooldown, hourly cap, audit rows, and notification pref checks. `SCANNER_ALERT` is OFF on every channel by default and is not in `TELEGRAM_ALERT_TYPES`.

20. **Routes and UI — PASS.** Seven app-shell pages under `/app/forex/scanner/...` plus the requested short URLs `/forex/scanner`, `/forex/scanner/watchlists`, `/forex/scanner/watchlists/[id]`, `/forex/scanner/settings`, `/forex/scanner/candidate/[id]`, `/forex/scanner/history`, `/forex/scanner/analytics`. The short URLs re-export the same authenticated pages. Every scanner page renders the visible risk notice; dashboard and candidate detail also state the completed-candle/no-lookahead rule.

21. **API contracts — PASS.** Session-authenticated scan, candidates, and config endpoints with ownership checks. Config accepts `PUT` or `POST`; candidates accept `limit`/`pageSize` plus `page`; scan accepts body or query fields. Reader/run aliases are exported for callers and tests (`getScannerHistory`, `getScannerCandidates`, `getScannerAlerts`, `getScannerJobs`, `requestScannerRun`, `processScannerQueue`).

22. **Documentation — PASS.** Created `docs/scanner/PHASE_17_SPEC.md`, `SCANNER_SCORE_METHODOLOGY.md`, `SCANNER_USER_GUIDE.md`, and this report. Updated `PROGRESS.md` with the scanner phase and evidence.

23. **Tests and quality gates — PASS.** Scanner unit suites passed **2 files / 49 tests, exit 0** (`43` pure + `6` server; `phase17-unit-3.log`). `bun run typecheck` exited 0 (`phase17-typecheck-4.log`). `bun run lint` exited 0 with 5 unrelated pre-existing warnings (`phase17-lint.log`). `bun run build` exited 0 and emitted all seven scanner routes plus both app-shell and short URL variants (`phase17-build.log`).

24. **Constraints, limitations, and stopping point — PASS.** No trade execution, no fabricated or stale-as-live data, no future-data leakage, no risk-engine bypass, all queries scoped by `requireUser()`, and Binary Options/Forex features preserved. Limitations documented: no live HTTP news provider; setup intelligence does not auto-derive structure/liquidity; no browser push/email/Telegram dispatch from this phase; no SSE/WebSocket fan-out; TwelveData fallback is 8/min and 800/day; D1/W1/MN1 are UTC-only; OANDA is not used. Local HTTP smoke verification timed out in this environment (no server response), so no HTTP 200 claim is made. The production build emitted two unrelated pre-existing Turbopack tracing warnings for `api/attachments/[id]`; no scanner warnings were reported. Phase 18 was not started; work stops here.

## Log locations

- `C:\Users\Nazbeen\AppData\Local\Temp\opencode\unit-tests-2.log`
- `C:\Users\Nazbeen\AppData\Local\Temp\opencode\scanner-db-push.log`
- `C:\Users\Nazbeen\AppData\Local\Temp\opencode\phase17-unit-3.log`
- `C:\Users\Nazbeen\AppData\Local\Temp\opencode\phase17-typecheck-4.log`
- `C:\Users\Nazbeen\AppData\Local\Temp\opencode\phase17-lint.log`
- `C:\Users\Nazbeen\AppData\Local\Temp\opencode\phase17-build.log`
