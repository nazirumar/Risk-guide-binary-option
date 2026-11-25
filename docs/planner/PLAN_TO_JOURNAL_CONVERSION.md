# Plan → Journal Conversion

**Phase 7 — spec §13**

## What it does

`convertPlanToJournalAction(planId)` turns an EXECUTED (or REVIEWED) plan into a Forex
journal trade — the same `Trade` spine + `ForexTradeDetail` row the journal, analytics
and discipline scoring already use (Phase 5). The journal record links back to the
plan; the original plan is never overwritten.

## Value transfer

**Actual values win** (what really happened), **planned values are preserved**:

| Journal field                                                      | Source                                                                                                                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Trade.asset` / `ForexTradeDetail.direction`                       | plan symbol (normalized) / BUY→LONG, SELL→SHORT                                                                                                             |
| `ForexTradeDetail.entryPrice`                                      | `actualEntry ?? plannedEntry`                                                                                                                               |
| `ForexTradeDetail.volumeLots`                                      | `actualVolume ?? plannedVolume`                                                                                                                             |
| `ForexTradeDetail.stopLoss`                                        | `actualStopLoss ?? plan.stopLoss`                                                                                                                           |
| `ForexTradeDetail.takeProfit`                                      | `actualTakeProfit ?? TP1`                                                                                                                                   |
| `ForexTradeDetail.plannedRiskAmount / plannedRiskPct / plannedRR`  | plan's calculation snapshot                                                                                                                                 |
| `ForexTradeDetail.session / setupType / spreadPips / slippagePips` | plan classification / execution record                                                                                                                      |
| `Trade.strategyId`                                                 | plan's forex strategy reference                                                                                                                             |
| `Trade.openedAt`                                                   | execution timestamp                                                                                                                                         |
| `Trade.followedPlan`                                               | false when execution was MODIFIED                                                                                                                           |
| `Trade.setupNotes`                                                 | structured planner context: market bias, setup rationale, entry confirmation, liquidity target, invalidation, setup label, checklist score, execution notes |

Binary-native spine columns keep the neutral placeholders the journal convention
defines (`payoutPercent 0`, `expiryMinutes 0`, `stake = risk-amount snapshot`,
mirrored CALL/PUT direction) so balance/analytics engines keep working unchanged.
The trade is created `OPEN` with `profitLoss 0` — the normal lifecycle takes over
from there (partial closes, realized P&L, review fields).

## Idempotency + duplicate prevention (§16)

- `TradePlan.journalTradeId` is a **unique** FK; conversion inside a transaction
  re-checks it first (concurrency-safe).
- Converting an already-converted plan returns `ok: true` with the SAME journal id —
  never a second trade.
- Only EXECUTED/REVIEWED plans convert; the action refuses others with the current
  status in the message.

## Plan integrity

The plan keeps every planned value (entry, SL, targets, risk, notes, checklist,
decision snapshot) plus the link (`journalTradeId`, `convertedAt`) and a status-history
entry. A plan review (`REVIEWED`) is separate from the journal's own review framework
(setup/execution quality, discipline score — those stay on the journal side).

## Rejection path

If a plan is blocked by risk rules it never reaches EXECUTED, so it can never convert —
the risk engine remains the authority end-to-end. Conversions are also rate-limited
(20 per 10 minutes per user).
