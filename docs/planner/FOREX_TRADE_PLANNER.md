# Forex Trade Planner — Architecture & Features

**Phase 7 — RiskGuard Multi-Market Trading Risk & Intelligence Platform**

## Purpose

The Forex Trade Planner lets a trader prepare, validate, save and review trade plans
BEFORE entering a position. It integrates market analysis, direction, entry, stop-loss,
multiple take-profit targets, position sizing, risk-to-reward, the Phase 4 risk engine,
currency exposure, margin estimation, session restrictions, discipline rules, strategy
selection and the pre-trade checklist.

**RiskGuard never places orders.** The planner is a preparation and discipline tool:
a plan that is "approved" means the risk engine found no violations — not that any
order was or will be sent anywhere.

## Route

`/app/forex-planner` (nav entry "Forex Trade Planner", `src/components/shell/nav-items.ts`).

Note: the Phase 7 spec suggested the literal path `/forex/planner`; the implementation
follows the existing application routing convention (`/app/forex-*` pages) so the
planner sits next to Forex Calculators, Risk Center, Journal and Analytics in the
same shell with the same auth/proxy guards (`src/proxy.ts`).

## Architecture

```
src/lib/forex-planner/            PURE planning logic (no DB, no React)
  lifecycle.ts                    Status state machine (§6)
  checklist.ts                    Default checklist, scoring, template validation (§7)
  calc.ts                         Workspace calculation bundle (§4/§9) — orchestrates
                                  the VERIFIED Phase 3 engines, zero duplicated math
  match.ts                        Plan ↔ MT5 position match scoring (§12)
  setup-labels.ts                 ICT/SMC label vocabulary (§8)

src/server/lib/forex-planner.ts   Ownership-scoped orchestration: workspace,
                                  dashboard, risk summary, quote lookup, expiry
                                  sweep, calc snapshots, match candidates
src/server/actions/forex-planner.ts  Zod-validated server actions: create/update/
                                  validate/activate/execute/review/cancel/convert,
                                  checklist templates, MT5 link/unlink, live preview
src/app/api/forex/planner/quote/route.ts  GET quote for a symbol (MT5 data only)
src/app/app/forex-planner/page.tsx        Server-loaded page
src/components/forex/
  ForexPlannerClient.tsx          Workspace + dashboard UI (client)
  ForexPlannerChecklistManager.tsx  Checklist template manager (client)
```

## Workspace (spec §3)

The Planner tab contains:

- **Account selector** — FOREX-market accounts only (market gate enforced server-side).
  Shows broker, currency, balance, equity, leverage. All values come from the
  `TradingAccount` row; nothing is invented.
- **Instrument selector** — symbol input with a datalist of active instruments
  (base/quote + broker symbol mappings from `BrokerInstrumentMap`). Symbol spellings
  are normalized the same way the journal normalizes them.
- **Trade direction** — BUY / SELL (mapped to LONG/SHORT internally).
- **Planning inputs** — planned entry, stop-loss, TP1–TP3 (each with an optional
  partial-exit share), volume (optional — engine-sized when empty), risk basis
  (equity/balance), risk percentage or fixed cash risk, strategy, setup type,
  timeframe, session, planned entry time, plan expiration.
- **Notes** — market bias, setup rationale, entry confirmation, liquidity target,
  invalidation condition, additional notes.
- **Pre-trade checklist** — template picker + the enabled items grouped by category.

## Live calculation (spec §4)

Every input change triggers a debounced `calculatePlanPreviewAction` that runs the
Phase 3 engines server-side and returns a serialized bundle. The React client renders
numbers only — **no trading math exists in any component**. The bundle includes:
SL distance (price/pips), pip value per lot with conversion provenance, intended
budget, theoretical vs normalized lots, estimated ACTUAL risk and %, remaining budget,
per-target distance/R:R/theoretical reward, blended R:R, margin estimate and notional
exposure — plus every engine warning and assumption verbatim.

When MT5 data is unavailable, the trader enters prices manually; manual inputs are the
plan's own numbers and are marked MANUAL in the quote indicator (§10 doc).

## Risk/reward visualization (spec §9)

An SVG strip (`RiskRewardVisual`) scales entry/SL/TP prices onto one axis: the risk
zone is red, each target's reward zone is green, with the R:R ratio per target and the
partial-share-weighted blended R:R underneath. Multiple targets are partial exits of
ONE position — never independent trades.

## Dashboard (spec §14)

The Dashboard tab shows today's plans grouped by status (drafts, ready, blocked,
active, executed, missed), the risk summary (equity, open risk, daily loss remaining,
free margin, planned open risk of READY/ACTIVE plans), plan-quality flags (missing
fields, never-validated plans, incomplete checklists, R:R below 1:1) and a recent-plan
history table with planned-vs-actual columns.

## Documentation set

| File                               | Topic                                       |
| ---------------------------------- | ------------------------------------------- |
| `FOREX_TRADE_PLANNER.md`           | This file — architecture + features         |
| `PRE_TRADE_VALIDATION.md`          | Server-side risk validation (§5)            |
| `CHECKLIST_SYSTEM.md`              | Checklist templates + scoring (§7)          |
| `TRADE_PLAN_LIFECYCLE.md`          | Status machine + history (§6)               |
| `PLAN_TO_JOURNAL_CONVERSION.md`    | Idempotent conversion (§13)                 |
| `EXECUTION_TRACKING.md`            | Execution confirmation + MT5 matching (§12) |
| `PHASE_7_IMPLEMENTATION_REPORT.md` | Files, tests, results, limitations          |
