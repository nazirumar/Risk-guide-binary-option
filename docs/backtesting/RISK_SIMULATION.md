# Risk Simulation

**Phase 11 — spec §9/§10 — backtest risk is ISOLATED from live settings**

Backtest risk configuration lives inside the frozen run snapshot — configuring
a backtest never touches live risk profiles (§10).

## Gates (evaluated before every fill; every block recorded as a skipped

opportunity with its reason — strategy logic cannot bypass them)

| Gate                 | Condition                                                          | Skip reason                                     |
| -------------------- | ------------------------------------------------------------------ | ----------------------------------------------- |
| Daily loss           | realized+floating loss ≥ `maxDailyLossPercent` of day-start equity | `DAILY_LOSS_LIMIT` (trading pauses for the day) |
| Drawdown halt        | equity ≥ `maxDrawdownPercent` below peak                           | simulation HALTS with the reason                |
| Open risk            | Σ open-position initial risk ≥ `maxOpenRiskPercent` of equity      | `MAX_OPEN_RISK`                                 |
| Concurrent positions | open count ≥ `maxConcurrentPositions`                              | `MAX_CONCURRENT_POSITIONS`                      |
| Trades per day       | filled orders today ≥ `maxTradesPerDay`                            | `MAX_TRADES_PER_DAY`                            |
| Consecutive losses   | losses streak ≥ `maxConsecutiveLosses` (0 = off)                   | `CONSECUTIVE_LOSSES`                            |
| Direction            | strategy direction vs config (LONG/SHORT/BOTH)                     | `DIRECTION_FILTER`                              |
| Session / weekday    | UTC window + weekday list                                          | `SESSION_FILTER`                                |
| News blackout        | within N minutes of a HIGH-impact event (Phase 8 calendar)         | `NEWS_BLACKOUT`                                 |
| Volatility band      | ATR% outside `[minAtrPercent, maxAtrPercent]`                      | `VOLATILITY_FILTER`                             |
| Sizing               | Phase 3 sizing rejects (below min lot, no stop, invalid)           | `SIZING_REJECTED`                               |

## Portfolio state (§11)

Balance, equity (mark-to-market on every bar), floating P&L, realized P&L,
peak equity, drawdown %, margin assumptions (leverage in config; margin
utilization cap available). The equity curve covers the WHOLE simulation —
open positions materially affect equity, so metrics never come from closed
trades alone.

## Currency exposure / margin

`maxMarginUtilizationPercent` and `maxExposurePercent` are enforced from the
config using the instrument contract size and rate provider; unavailable rates
block the measurement (never guessed).
