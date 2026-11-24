# Forex Risk Engine — Architecture

**Phase 4 — RiskGuard · Modules: `src/lib/forex-risk/*` (pure engines), `src/server/lib/risk/forex-engine.ts` (orchestration)**

---

## 1. What the engine answers (§2)

For every proposed forex trade the engine answers, deterministically:

1. Can this trade be accepted under the configured risk rules? → `outcome: ALLOW | ALLOW_WITH_WARNING | BLOCK`
2. How much risk is already open? → open-risk engine (`evaluateOpenRisk`)
3. How much additional risk can the account accept? → `remainingRiskBudget`
4. Which rules would the proposed trade violate? → `violatedRules` + `reasonCodes`
5. What is the remaining daily/portfolio budget? → daily-loss + open-risk budgets
6. Allow, warn or block? → per-rule WARN/BLOCK actions aggregated (§3)

It is a **decision system, not an execution system** — it never closes positions or places orders.

## 2. Layering

| Layer                                                 | Modules                                                                                                                                                | Rules                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Pure engines (`src/lib/forex-risk/`)                  | `risk-profile`, `decision`, `trade-risk`, `open-risk`, `daily-loss`, `drawdown`, `margin-protection`, `currency-exposure`, `correlation`, `discipline` | No DB, no React, no live data. Rates enter via `FxRateProvider`; correlation data via `CorrelationSeriesInput`. Decimal-safe.     |
| Orchestration (`src/server/lib/risk/forex-engine.ts`) | `loadForexRiskContext`, `evaluateForexTradeRisk`, `getForexRiskOverview`, `saveForexRiskProfile`, `recordEquitySnapshot`                               | Ownership-scoped loading, profile persistence, event + snapshot writing, audit.                                                   |
| Unified dispatch (`src/server/lib/risk/engine.ts`)    | `evaluateTradeRisk`                                                                                                                                    | `FOREX` proposals → forex engine; `BINARY_OPTIONS` → the legacy Phase 7 path unchanged (§16 market separation; tested both ways). |

Binary calculations (`src/lib/calc/*`, `src/server/lib/risk-check.ts`) never import the forex risk modules and vice versa.

## 3. Decision model (§3)

- Severity levels: `INFO < LOW < MEDIUM < HIGH < CRITICAL` (worst fired rule wins).
- Outcomes: `ALLOW` (nothing fired), `ALLOW_WITH_WARNING` (only WARN-action rules fired — still an approval, visibly warned), `BLOCK` (any BLOCK-action rule fired — never presented as approved).
- Shared-contract compatibility: every forex decision carries `legacySeverity` (OK/WARN/BLOCK) and maps losslessly onto the Phase 2 `TradeRiskDecision` fields; Phase 2's reason-code enum was extended additively (legacy reason strings still map to exactly the same codes — regression-tested).
- Every decision carries `evaluationId` (UUID), `accountId`, `market: "FOREX"`, `evaluatedAt`, `remainingRiskBudget`, `assumptions[]` (data-quality disclosures).

## 4. Evaluation pipeline (`evaluateForexTradeRisk`)

1. Ownership-scoped account load (foreign id → `ACCOUNT_NOT_FOUND`).
2. Profile load (no row → all-disabled config; `requireStopLoss` defaults true).
3. Spec resolution (built-in → DB `Instrument` overrides; unknown symbol → hard refusal).
4. Context: open positions (unique Trade rows + `ForexTradeDetail`), today's counts/P&L/flows, closed-trade tail, equity snapshots, last BLOCK event (cooldown/lockout inputs).
5. Engines run: discipline → trade-risk (with streak-reduced budget) → open-risk → daily-loss → drawdown → margin → currency exposure → correlation (only with supplied series; Phase 4 ships no provider, so the check reports **inactive** rather than inventing coefficients).
6. `aggregateDecision` → validate against the Zod decision schema → persist `ForexRiskEvent` (when ≥ 1 rule fired) + `AccountEquitySnapshot`.

## 5. Honest-data guarantees

- No live prices in Phase 4 → remaining stop risk priced at **entry**, unrealized daily P&L excluded — each stated as a disclosed assumption, never a fabricated figure.
- Missing conversion data → money figures `null` with `code`, never a silent 1:1.
- Missing margin data → `MARGIN_DATA_UNAVAILABLE` warning; totals that would understate usage say so.
- No correlation provider → `INSUFFICIENT_DATA` semantics (the check is inactive), no invented coefficients.

## 6. Known limitations

1. Remaining risk is entry-priced until a market-data provider supplies current prices (interface is ready: `OpenPositionInput.currentPrice`).
2. Correlation is inactive without a configured provider (engine fully built + tested at unit level).
3. Losses close positions? Never — policy is warn/block only (§7).
4. Exposure concentration uses net/gross shares, not a broker's SPAN-style margin methodology.
