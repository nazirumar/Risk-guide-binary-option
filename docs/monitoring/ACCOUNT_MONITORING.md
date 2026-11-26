# Account Monitoring

**Phase 10 — spec §4A**

## What is monitored (per MT5 account)

Balance, equity, floating P&L, used margin, free margin, margin level
(equity ÷ margin × 100), the daily equity baseline, current daily loss, current
drawdown (from the running equity peak), account currency, and the Phase 4
engine's open-risk percent. **All numbers come from the Phase 6 sync rows and
the Phase 4 engine — this monitor never re-implements risk math.**

## Detections (all thresholds user-configurable)

| Detection            | Condition                                                                               | Rule key / category               |
| -------------------- | --------------------------------------------------------------------------------------- | --------------------------------- |
| Daily loss           | equity ≥ `limitPercent` below today's baseline; `criticalPercent` escalates to CRITICAL | `DAILY_LOSS` / DAILY_LOSS         |
| Drawdown             | equity ≥ `limitPercent` below the running peak                                          | `DRAWDOWN` / DRAWDOWN             |
| Margin level         | equity/margin ≤ `limitPercent` (fires BELOW the floor); `criticalPercent` escalates     | `MARGIN_LEVEL` / MARGIN_RISK      |
| Free margin          | freeMargin ≤ `limitPercent` of equity (only when margin is used)                        | `FREE_MARGIN` / MARGIN_RISK       |
| Rapid equity decline | drop ≥ `limitPercent` within `windowMinutes` of the previous snapshot                   | `EQUITY_DECLINE` / ACCOUNT_RISK   |
| Open risk            | Phase 4 `totalOpenRiskPercent` ≥ `limitPercent` / `criticalPercent`                     | `OPEN_RISK` / ACCOUNT_RISK        |
| Stale data           | Phase 6 freshness STALE/UNKNOWN                                                         | `CONNECTION_STALE` / DATA_QUALITY |

## Baseline & peak semantics

- **Daily baseline**: the first cycle of a UTC day freezes `dailyBaselineEquity`
  from the previous snapshot's equity; same-day cycles keep it. Reset happens
  automatically at the next day boundary (no cron dependency).
- **Peak equity**: a monotonic high-water mark per account — drawdown is measured
  from it, so a recovery does not erase the drawdown record.

## Honest-data rules

- Stale snapshots are stored with `isStale = true` and `freshness` — the UI
  shows an explicit STALE badge and never treats the numbers as live (§8E/§12).
- A missing margin level (no margin used) never produces a margin alert.
- Open-risk is `null` when the Phase 4 evaluation is blocked (e.g. stale data) —
  the monitor stays silent rather than guessing.
