# Phase 4 Implementation Report — Forex Risk Management Engine

**Branch:** main · **Base:** `30ae86d` (Phase 3) · **Date:** 2026-11-24 · **Mode:** full professional implementation · **Binary Options behavior preserved (verified).**

---

## 1. Gate execution (§1)

Phase 1/2/3 commits, documentation and code verified present in the working tree (`382c98c`, `0b06d44`, `30ae86d`); the Phase 3 calculation suite re-run clean (`tests/forex` exit 0) and `tsc --noEmit` clean before any Phase 4 code was written. **No stop condition fired** — all seven Phase 3 capabilities (specs, pips, pip value, sizing, SL/TP, margin, P&L) verified operational before risk controls were built on them.

## 2. Architecture implemented (§3/§16)

- **Pure engines** (`src/lib/forex-risk/`, 10 modules): `risk-profile` (config model + conservative starter), `decision` (severity INFO…CRITICAL, outcomes ALLOW / ALLOW_WITH_WARNING / BLOCK, deterministic aggregation), `trade-risk`, `open-risk`, `daily-loss` (timezone-aware), `drawdown`, `margin-protection`, `currency-exposure`, `correlation`, `discipline`. No DB/React/live data; Decimal.js; rates via `FxRateProvider`; correlation via `CorrelationSeriesInput`.
- **Orchestration** (`src/server/lib/risk/forex-engine.ts`): ownership-scoped context loading, spec resolution with broker-spelling normalization ("EUR/USD" → EURUSD), decision aggregation, event + snapshot persistence, audited config saves, dashboard aggregation.
- **Unified dispatch**: `evaluateTradeRisk` now routes FOREX proposals (with full detail) to the forex engine; BINARY proposals keep the legacy path byte-identical. Forex rules never run against binary trades and vice versa (both directions covered by tests). The Phase 2 contract was extended **additively** (new reason codes + recommended actions); legacy reason→code mappings regression-tested unchanged.
- **Contract compatibility**: every forex decision carries `legacySeverity` (OK/WARN/BLOCK) and maps onto the Phase 2 `TradeRiskDecision`; the Phase 4 superset (`outcome`, severity levels, `evaluationId`, `accountId`, `market`, `assumptions`) is validated by its own Zod schema.

## 3. Database changes (§15)

- New models: **`ForexRiskProfile`** (1:1 per account; every threshold nullable = rule disabled; `ruleOverrides` Json for per-rule WARN/BLOCK; monotonic `version`), **`ForexRiskEvent`** (audit history), **`AccountEquitySnapshot`** (drawdown series). 53 new columns total, 10 indexes, additive FKs with Cascade.
- Migration `20261124130000_phase4_forex_risk`: generated via `prisma migrate diff`, **zero DROP/ALTER-destructive statements**. Applied on a real PostgreSQL 16 (`embedded-postgres` binaries, full 5-migration chain, `migrate deploy` exit 0); preservation verified (existing User/TradingAccount/Trade rows intact; new tables empty and functional). Schema snapshot diff + `prisma validate` clean; client regenerated.
- No DB reset; no historical records touched.

## 4. Risk rules implemented (§4-§12)

| Area              | Rules (all threshold-configurable, per-rule enable + WARN/BLOCK)                                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-trade (§5)    | `TRADE_RISK_EXCEEDS_LIMIT` (budget = min(percent×equity, fixed cash), excess disclosed), `TRADE_RISK_MISSING_STOP_LOSS` (requireStopLoss; risk never computed as zero), `MIN_STOP_LOSS_DISTANCE`, `TRADE_SIZE_LIMIT`, `TRADE_RISK_INVALID`                 |
| Open risk (§6)    | `OPEN_RISK_LIMIT_EXCEEDED` (Σ remaining stop risk, per-position and portfolio), `MAX_OPEN_POSITIONS_EXCEEDED`, missing-SL policy (`FULL_PER_TRADE_BUDGET` / `REFERENCE_PRICE` / unknown-with-disclosure), duplicate-position guard                         |
| Daily (§7)        | `DAILY_LOSS_LIMIT` (percent of flow-adjusted baseline), `DAILY_LOSS_AMOUNT_LIMIT`, `DAILY_PROFIT_TARGET_REACHED` (profit lock); methodology switch `REALIZED_ONLY` / `REALIZED_PLUS_UNREALIZED`; timezone-aware resets (device-clock changes cannot reset) |
| Drawdown (§8)     | `DAILY/WEEKLY/MONTHLY/MAX_DRAWDOWN_LIMIT` — peaks from equity snapshots only; balance/equity basis; missing history → null (never guessed)                                                                                                                 |
| Exposure (§9)     | `CURRENCY_CONCENTRATION` — real leg-based net/gross per currency, account valuation with explicit unavailability                                                                                                                                           |
| Correlation (§10) | `CORRELATION_CONCENTRATION` — Pearson over supplied series, lookback/min-observations/quality gates, `INSUFFICIENT_DATA`/`INVALID_SERIES` instead of invented values; inactive without a provider (disclosed)                                              |
| Margin (§11)      | `MARGIN_INSUFFICIENT` (utilization limit, free-margin floor, post-trade proof), `MARGIN_UTILIZATION_WARNING` (80% band), `MARGIN_DATA_UNAVAILABLE` as an uncertainty disclosure (not a violation)                                                          |
| Discipline (§12)  | `MAX_CONSECUTIVE_LOSSES`, `LOSS_STREAK` (risk REDUCTION only — no martingale), `MAX_TRADES_PER_DAY` (opened-today semantics), `COOLDOWN_ACTIVE`, `ACTIVE_LOCKOUT`; trade quality tracked separately from outcome                                           |

## 5. Dashboard (§14)

`/app/forex-risk` — server-loaded, ownership-scoped **Forex Risk Center**: account overview (equity/balance/daily P&L/budgets), 8 risk indicators with value + limit + textual status (never color-only), open risk per position table (missing-SL flags), currency exposure table (native + account-currency, concentration notice), recent risk events (rule, severity, decision), the full configuration editor (grouped thresholds, save → audit + version bump), and a verbatim assumptions/data-quality panel. Responsive (grid collapses on mobile); nav entry added.

## 6. Test results — exact commands and counts (§17/§19)

| Command (with `DATABASE_URL` = real PostgreSQL 16)               | Result                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| `npx vitest run tests/forex-risk`                                | 9 files, **91 passed / 8 DB-gated** (pre-DB-fixtures phase) |
| `npx vitest run tests/multi-market tests/forex-risk tests/forex` | **26 files, 330 passed / 0 failed**                         |
| `npm test` (FULL suite, real DB)                                 | **74 files, 1462 passed / 0 failed / 0 skipped — exit 0**   |
| `npx tsc --noEmit`                                               | exit 0                                                      |
| `npx eslint .`                                                   | 0 errors / 1 pre-existing warning (exit 0)                  |
| `npm run build`                                                  | exit 0 (standalone output)                                  |
| `npx prisma migrate deploy` (5-migration chain)                  | all applied, preservation checks pass                       |

Phase 4 test suites: `risk-profile` (10), `decision` (8), `trade-risk` (14), `open-risk` (9), `daily-loss-drawdown` (21), `exposure-correlation` (17), `margin-discipline` (16), `engine-integration` (8, DB), `binary-risk-regression` (4). All expected values independently computed (Python decimal / hand algebra) — e.g. §5's exact example (permitted $10, proposed $15, excess $5 → BLOCK) passes at unit **and** DB-integration level.

## 7. Binary Options regression results (§17)

- Full-suite run on real Postgres: **1462/1462** — every existing Binary account/payout/staking/risk/ownership test passes unchanged.
- `tests/forex-risk/binary-risk-regression.test.ts`: all 12 legacy reason codes present; 11 legacy reason strings map to identical codes; legacy strings can never produce a forex-only code; recommended actions unchanged.
- Structural separation from Phase 3 retained (no cross-imports, tested).

## 8. Issues found and fixed during implementation

- `evaluateTradeRisk` dispatch superseded Phase 2's "legacy engine for every market" — Phase 2's forex-budget integration test was **adapted** (forex profile + full proposal detail + opened-today frequency semantics), with the supersession documented; the binary path itself is untouched.
- Spec lookup normalizes broker symbol spellings ("EUR/USD") while journal rows keep the raw spelling.
- Prisma column-name mismatch (`lossBasis` → `dailyLossBasis`) caught by the real-DB run.
- Margin data uncertainty moved from a WARN violation to an assumption-level disclosure (a missing estimate is not a breach).

## 9. Known limitations (§21)

1. **No live prices in Phase 4**: remaining stop risk is entry-priced and unrealized daily P&L excluded — each disclosed in decision assumptions (`OpenPositionInput.currentPrice` is ready for a provider).
2. **Correlation inactive without a provider** (engine complete + tested; activates automatically on supplied series).
3. Margin figures are flat-rate approximations; tiered/hedged rules are refused, not approximated.
4. DST transition days can shift the daily boundary by one hour (offset-at-evaluation semantics, documented).
5. Cooldown/lockout derive from the latest BLOCK event; "require manual acknowledgement" is implemented as the cooldown gate, not a separate acknowledgement workflow.
6. Risk-profile per-rule overrides are edited via the config JSON in this phase (the UI exposes thresholds + requireStopLoss).

## 10. Acceptance criteria (§20)

| #   | Criterion                               | Status                                                   |
| --- | --------------------------------------- | -------------------------------------------------------- |
| 1   | Individual trade risk evaluation        | ✅ (unit + DB)                                           |
| 2   | Total open risk correct                 | ✅ (dedupe, policies, mixed directions)                  |
| 3   | Daily loss limits                       | ✅ (both bases, flows, timezone resets)                  |
| 4   | Drawdown controls                       | ✅ (daily/weekly/monthly/peak, snapshots)                |
| 5   | Currency exposure correct               | ✅ (leg-based, net/gross, valuation flags)               |
| 6   | Correlation uses real supplied data     | ✅ (interface + strict gates; inactive without provider) |
| 7   | Margin protection with assumptions      | ✅                                                       |
| 8   | Loss-streak / discipline controls       | ✅ (reduction-only)                                      |
| 9   | Risk events securely persisted          | ✅ (ownership-scoped, versioned, audited)                |
| 10  | Forex Risk Center operational           | ✅                                                       |
| 11  | Unified evaluation dispatches correctly | ✅ (both directions tested)                              |
| 12  | Binary behavior intact                  | ✅ (1462/1462)                                           |
| 13  | Important rules automated-tested        | ✅ (91 Phase 4 tests + integration)                      |
| 14  | Documentation complete                  | ✅ (8 docs incl. this report)                            |

**PHASE 4: COMPLETE.** Phase 5 NOT started — awaiting instruction.
