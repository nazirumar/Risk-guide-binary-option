# Pre-Trade Validation — Server-Side Risk Authority

**Phase 7 — spec §5/§16**

## Principle

**The frontend is never the authority for risk approval.** Every validation runs the
Phase 4 forex risk engine (`evaluateForexTradeRisk`, `src/server/lib/risk/forex-engine.ts`)
on the server, with the account, profile, open positions, daily activity, equity
snapshots and violation history loaded ownership-scoped from the database. A client
cannot submit, fake or persist a decision.

## Rules evaluated

Every plan validation evaluates the full Phase 4 rule set against the plan's proposal
(symbol, direction, planned entry, stop-loss, volume):

- Per-trade risk: `TRADE_RISK_EXCEEDS_LIMIT`, `TRADE_RISK_INVALID`,
  `TRADE_SIZE_LIMIT`, `MIN_STOP_LOSS_DISTANCE`, `TRADE_RISK_MISSING_STOP_LOSS`
  (when `requireStopLoss` is on)
- Open risk: `OPEN_RISK_LIMIT_EXCEEDED`, `MAX_OPEN_POSITIONS_EXCEEDED`,
  `AGGREGATE_EXPOSURE_EXCEEDED`
- Daily loss / profit lock: `DAILY_LOSS_LIMIT`, `DAILY_LOSS_AMOUNT_LIMIT`,
  `DAILY_PROFIT_TARGET_REACHED`
- Drawdown: daily / weekly / monthly / max `*_DRAWDOWN_LIMIT`
- Margin: `MARGIN_UTILIZATION_WARNING`, `MARGIN_INSUFFICIENT`, `MARGIN_DATA_UNAVAILABLE`
- Currency exposure: `CURRENCY_CONCENTRATION`
- Discipline: `MAX_CONSECUTIVE_LOSSES`, `LOSS_STREAK`, `MAX_TRADES_PER_DAY`,
  `COOLDOWN_ACTIVE`, `ACTIVE_LOCKOUT`

Per-rule WARN/BLOCK actions respect the profile's `ruleOverrides`; the aggregation is
deterministic (worst rule wins). Correlation remains inactive until a provider supplies
return series (disclosed, never invented coefficients).

## Outcomes

| Outcome              | Meaning               | Plan effect                                          |
| -------------------- | --------------------- | ---------------------------------------------------- |
| `ALLOW`              | No rule fired         | DRAFT/BLOCKED → **READY**; `approvedSnapshot` frozen |
| `ALLOW_WITH_WARNING` | Only WARN rules fired | → READY with the warnings displayed                  |
| `BLOCK`              | ≥1 BLOCK rule fired   | → **BLOCKED** with reasons; notification created     |

The workspace validation panel displays: overall decision, severity, each violated
rule (code, action, message + values), warnings, remaining risk budget (daily,
per-trade, open risk), the recommended action, and the evaluation timestamp.

## The approval snapshot (§11)

When a plan passes validation, `approvedSnapshot` stores `{approvedAt, decision,
plannedEntry, stopLoss, plannedVolume, riskAmount, plannedRR}` at approval time.
Later changes to the account's risk profile **never silently reinterpret** a historical
approval — the snapshot is the record of what the engine said and with which numbers.

Re-validation always refreshes `riskDecision`/`riskEvaluatedAt`; a READY plan whose
conditions worsened (tighter profile, more open risk, daily loss) becomes BLOCKED on
the next validation — including at activation time.

## Blocked plans stay blocked (§6)

A BLOCKED plan refuses edits (`updateTradePlanAction` returns an explanatory failure).
The correction path is explicit: **BLOCKED → DRAFT** ("Back to draft") → fix inputs →
**validate** again. Only a passing server-side evaluation moves a plan to READY. There
is no client-side "approve anyway".

## Activation re-validates

`activatePlanAction` (READY → ACTIVE) runs a fresh validation first. If the fresh
decision is BLOCK, the plan lands in BLOCKED instead of ACTIVE and the action returns
the reason. Risk limits reached between approval and activation therefore still block.

## Persistence + audit

- Every validation persists the decision JSON on the plan (`riskDecision`,
  `riskEvaluatedAt`).
- The Phase 4 engine writes `ForexRiskEvent` rows for every evaluation that fired ≥1
  rule and records an `AccountEquitySnapshot` (drawdown series).
- Transitions append `TradePlanStatusHistory` rows (from, to, reason) and `AuditLog`
  entries for create/update/activate/execute/convert/cancel.

## API surface

| Action                              | Guard                                                      |
| ----------------------------------- | ---------------------------------------------------------- |
| `validatePlanAction(planId)`        | `requireUser()` + plan ownership; DRAFT/BLOCKED/READY only |
| `activatePlanAction(planId)`        | lifecycle guard READY→ACTIVE + fresh validation            |
| `validateTradePlan(userId, planId)` | server lib — used by both actions                          |

Blocked-plan notifications use the existing notification preferences
(`createNotificationIfAllowed`, type `PLANNER_PLAN_BLOCKED`) — in-app by default,
honoring the user's settings; no guaranteed-delivery claims.
