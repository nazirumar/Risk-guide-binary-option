# Performance Metrics

**Phase 11 — spec §12 — definitions & honesty rules**

All metrics are computed SERVER-side (`computeAnalytics`) from the simulation
output; client-submitted numbers are never trusted (§18).

## Definitions

| Metric              | Definition                                               | Undefined →                                                           |
| ------------------- | -------------------------------------------------------- | --------------------------------------------------------------------- |
| Win rate            | winners ÷ closed trades × 100                            | null                                                                  |
| Profit factor       | gross profit ÷ \|gross loss\|                            | null (no losses — not "infinite")                                     |
| Expectancy          | net profit ÷ closed trades (currency per trade)          | null                                                                  |
| Average R / Total R | mean/Σ of per-trade R = net profit ÷ initial risk amount | null                                                                  |
| Max drawdown %      | max (peak − equity)/peak over the whole curve            | 0 only if truly no drawdown                                           |
| Average drawdown %  | mean of the per-bar drawdown series                      | null                                                                  |
| Recovery factor     | net profit ÷ max drawdown in currency                    | null                                                                  |
| Sharpe / Sortino    | annualized (×√252) from DAILY equity returns             | null with < 10 daily observations or zero variance — **never fake 0** |
| Return %            | net profit ÷ initial capital                             | null                                                                  |
| Avg holding time    | mean trade duration                                      | null                                                                  |

Behavior: max/average win & loss streaks, trades per day/week/month (null when
the sample window is too short).

## Breakdowns (with per-bucket net, win rate, avg R)

Direction · session (UTC Asia/London/overlap/NY — documented approximation) ·
day of week · month · setup tag · duration bucket.

## Distributions

R-multiple buckets (≤−2R … >3R) and P&L buckets — displayed as charts.

## Statistical caution (§12)

- `null` renders as "n/a" in the UI — a missing metric is NEVER shown as 0.
- Every results page shows a **sample-size warning**: <30 closed trades =
  "too small for statistical confidence — NOT evidence of an edge"; <100 =
  "indicative only".
- Sharpe/Sortino require ≥10 daily observations; with fewer, the fields read
  n/a instead of a meaningless number.
- Zero-denominator cases (no losses, no R data) return null, not ∞/0.
