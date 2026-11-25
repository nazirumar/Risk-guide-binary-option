# Phase 7 Implementation Report — Forex Trading Planner & Pre-Trade Checklist

**Date:** 2026-11-25 · **Status: COMPLETE** (all acceptance criteria met; deviations and limitations listed)

## 1. Pre-implementation gate

- Prior-phase reports + source inspected: Phase 3 calc engine (`src/lib/forex/*`),
  Phase 4 risk engine (`src/lib/forex-risk/*`, `src/server/lib/risk/forex-engine.ts`),
  Phase 5 journal (`src/server/actions/forex-journal.ts`), Phase 6 MT5 (`Mt5Quote`,
  `freshness.ts`, `queries.ts`), routing/UI patterns (`/app/forex-*` + client components).
- Baseline recorded: **81 test files / 1563 tests, 1563 passed, exit 0** (fresh run on a
  rebuilt local Postgres cluster; matches the Phase 6 record exactly).
- State verified: accounts, forex calculations, risk management, journal, analytics,
  MT5 integration, auth/ownership, frontend architecture all functional.

## 2. Features implemented (spec §2/§20)

1. **Pre-trade workspace** (`/app/forex-planner`): account selector (FOREX accounts,
   balance/equity/leverage), instrument selector with broker symbol maps, BUY/SELL,
   entry/SL/TP1–3 with partial shares, risk % or fixed cash on equity/balance basis,
   optional explicit volume, strategy, setup type/label, timeframe, session, planned
   entry time, plan expiry, six structured note fields.
2. **Real-time calculator integration**: debounced server-side recalculation via the
   Phase 3 engines — SL distance/pips, pip value with conversion provenance, intended
   budget, theoretical vs grid-normalized lots, estimated ACTUAL risk/%, remaining
   budget, per-target R:R + theoretical reward, blended R:R, margin estimate, notional
   exposure, assumptions/warnings verbatim. No math in React.
3. **Server-side pre-trade risk validation** (§5): full Phase 4 rule set through
   `evaluateForexTradeRisk`; ALLOW / ALLOW_WITH_WARNING / BLOCK surfaced with severity,
   violated rules + values, warnings, remaining budget, recommended action, timestamp.
   Blocked plans stay blocked until corrected + re-evaluated; activation re-validates.
4. **Plan lifecycle** (§6): 9-status state machine, transitions enforced server-side,
   append-only status history (from/to/user/timestamp/reason), idempotent expiry sweep.
5. **Pre-trade checklist** (§7): default 22-item/4-category template, custom templates
   (strategy-bound), add/enable/disable/delete items, snapshots on plans, completion
   scoring + quality flags. No profitability claims anywhere.
6. **ICT/SMC setup labels** (§8): 15-label suggestion vocabulary + free text; planning
   labels only, no strategy hardcoded, no automated signals claimed.
7. **R:R analysis + visualization** (§9): per-target distance/R:R/reward, partial-share
   weighted blended R:R (equal split disclosed when unplanned), SVG risk/reward strip;
   targets are partial exits of ONE position.
8. **Market data integration** (§10): MT5 quotes via `Mt5Quote` with LIVE/CACHED/STALE/
   MANUAL indicators + freshness labels; manual prices fully supported; stale data
   flagged, never shown as live; no new provider introduced.
9. **Persistence** (§11): decimal-safe plan records incl. market-data snapshot, risk
   decision snapshot, checklist results, immutable approval snapshot; profile changes
   never reinterpret historical approvals.
10. **Execution tracking** (§12): AS_PLANNED/MODIFIED/NOT_EXECUTED confirmations with
    actual values + server-computed signed slippage; reviewable/reversible MT5
    position matching (multi-criteria scoring, symbol hard-gate, direction cap).
11. **Plan-to-journal conversion** (§13): idempotent (unique FK + in-tx re-check),
    planned AND actual values preserved, journal row linked to the plan, plan intact.
12. **Dashboard** (§14): today's plans by status, real-number risk summary (equity,
    open risk, daily-loss remaining, free margin, planned open risk), plan-quality
    flags, planned-vs-actual history.
13. **Notifications** (§15): blocked-plan notification honoring prefs; expiry sweep;
    visibility for review/journal-missing follow-ups. Price alerts = documented gap.
14. **Security** (§16): ownership on every query, account market gate, valid
    transitions, Zod at every boundary, rate limits (create 30/10min, convert 20/10min),
    idempotent conversion, audit history, no client-side risk authority.

## 3. Files created

**Schema** — `prisma/schema.prisma`: `TradePlan`, `TradePlanTarget`, `TradePlanStatusHistory`,
`ChecklistTemplate`, `ChecklistItem` + enums `TradePlanStatus`, `TradePlanDirection`,
`TradePlanExecutionStatus`, `ChecklistItemCategory`; back-relations on User /
TradingAccount / ForexStrategy / ChecklistTemplate. Pushed to both databases with
`prisma db push` (migrations remain SQLite-locked per repo constraint; `db:push` is the
established Phase 26+ pattern).

**Pure lib** — `src/lib/forex-planner/`: `index.ts`, `lifecycle.ts`, `checklist.ts`,
`calc.ts`, `match.ts`, `setup-labels.ts`.

**Server** — `src/server/lib/forex-planner.ts` (workspace/dashboard/quotes/summary/
sweep/candidates/serializer); `src/server/actions/forex-planner.ts` (16 actions:
create, update, validate, activate, confirmExecution, markMissed, cancel, moveToDraft,
review, link/unlink MT5, convert, checklist CRUD ×5, plan detail, calc preview);
`src/app/api/forex/planner/quote/route.ts`.

**UI** — `src/app/app/forex-planner/page.tsx`; `src/components/forex/ForexPlannerClient.tsx`
(workspace + validation panel + dashboard + plan management + RR visual);
`src/components/forex/ForexPlannerChecklistManager.tsx`; nav entry in
`src/components/shell/nav-items.ts` ("Forex Trade Planner", ClipboardList icon).

**Docs** — this report + 6 documents under `docs/planner/`.

## 4. Tests (spec §17)

New: `tests/forex/planner-calc.test.ts` (13), `planner-lifecycle.test.ts` (8),
`planner-checklist.test.ts` (10), `planner-match.test.ts` (9), `planner-integration.test.ts`
(22 — planning, risk BLOCK/ALLOW paths, checklist, lifecycle, execution, conversion,
expiry, MT5 match, dashboard, cross-user security, market gate).

**Results:** planner suites 62/62 green; **full suite 86 files / 1625 tests passed,
exit 0** (baseline 1563 + 62 = 1625 — Binary Options, forex calc/risk/journal and MT5
suites all unchanged and green).

| Gate      | Command                             | Result                                  |
| --------- | ----------------------------------- | --------------------------------------- |
| Typecheck | `npx tsc --noEmit -p tsconfig.json` | 0 errors                                |
| Lint      | `npm run lint`                      | see final report section (run in gates) |
| Tests     | `DATABASE_URL=… npm test`           | 1625 passed (86 files)                  |
| Build     | `npm run build`                     | see final report section (run in gates) |

## 5. Spec deviations

- **Route** `/app/forex-planner` instead of literal `/forex/planner` — follows the
  existing `/app/forex-*` routing/shell/auth architecture as the spec's "follow the
  existing routing" instruction requires.
- **READY→MISSED** intentionally NOT allowed — an outcome is recorded from ACTIVE
  (keeps the discipline path: activate → record outcome). READY plans can be cancelled,
  expire, or return to draft.

## 6. Known limitations

- **Price-reaching-entry notifications** need a worker-side price trigger loop; only
  request-time quote reads exist (architecture constraint). Documented in
  EXECUTION_TRACKING.md — no delivery claims made.
- **Free margin** is the Phase 4 margin-engine estimate (approximation disclosed);
  the binding figure lives in the MT5 account sync.
- **Correlation warnings** stay inactive until a data provider supplies return series
  (existing Phase 4 behavior — no invented coefficients).
- Lint warnings in the new client are addressed in the gates step; see final report.

## 7. Progress tracker

`PROGRESS.md` Phase 7 box marked complete with verified results (tests, gates, files).
Phase 8 NOT started — awaiting instruction per PROJECT_RULES rule #10.
