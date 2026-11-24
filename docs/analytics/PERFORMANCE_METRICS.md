# Performance Metrics — Definitions & Edge Cases

**Phase 5 · Implementation: `src/lib/forex-analytics/metrics.ts` (single source of truth)**

---

## 1. Trade classification

| Class      | Rule                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------- |
| Closed     | `closedAt ≠ null` AND finite net P&L                                                               |
| Open       | everything else — counted in `openPositions`, excluded from EVERY rate/expectancy/drawdown formula |
| Win        | netPnl > +0.005 (account units)                                                                    |
| Loss       | netPnl < −0.005                                                                                    |
| Break-even | \|netPnl\| ≤ 0.005 — counts in `sampleSize`, excluded from win/loss rates, expectancy and streaks  |

Rationale: including BE trades in the denominator deflates the win rate of traders who scratch trades deliberately; both views are exposed (`winRate`, `winRateIncludingBE`) so the definition is never hidden.

## 2. Formula reference (with edge behavior)

| Metric              | Formula                                     | Zero/insufficient data                                          |
| ------------------- | ------------------------------------------- | --------------------------------------------------------------- |
| Win rate            | W ÷ (W+L) × 100                             | null when W+L = 0                                               |
| Win rate incl. BE   | W ÷ closed × 100                            | null when closed = 0                                            |
| Gross profit / loss | Σ positive / Σ\|negative\|                  | 0 is a true zero (sums)                                         |
| Net profit          | GP − GL                                     | 0 is a true zero                                                |
| Avg win / loss      | GP÷W / GL÷L                                 | null when W/L = 0                                               |
| Largest win / loss  | max / min                                   | null when none                                                  |
| Profit factor       | GP ÷ GL                                     | null + `profitFactorInfinite` when GL = 0 (never reported as 0) |
| Expectancy (money)  | wr·avgWin − lr·avgLoss                      | null when wr, avgWin or avgLoss missing                         |
| Avg R / Total R     | mean/Σ of recorded R-multiples              | null when none recorded; `rMissingCount` disclosed              |
| Expectancy (R)      | = averageR                                  | same                                                            |
| Max drawdown        | max(peak − value) over the cumulative curve | null when no closed trades                                      |
| Max drawdown %      | dd ÷ running peak × 100                     | null when the peak ≤ 0                                          |
| Recovery factor     | net ÷ maxDD                                 | null when dd = 0                                                |
| Avg risk %          | mean of recorded riskPct                    | null when none recorded                                         |
| Holding times       | mean/max/min of (closedAt − openedAt)       | null when no valid pairs                                        |
| Trades/day          | closed ÷ ACTIVE days (days with ≥ 1 close)  | null when no closes                                             |

Every null carries a NOTE (the `notes[]` array travels to the dashboard's data-quality panel).

## 3. R-multiple discipline

R = realized P&L ÷ planned risk (recorded at close by the Phase 3 engine when a planned risk exists). The engine NEVER recomputes R from thin air and never fills missing R with 0 — missing entries are counted (`rMissingCount`) and excluded, with the count disclosed in the notes and the UI.

## 4. Drawdown reference points

- Curve: cumulative NET P&L of closed trades in chronological order (by closedAt).
- Peak: running maximum of that curve.
- Drawdown: peak − current; % against the running peak (a peak ≤ 0 yields null %, not a negative or infinite number).
- The ACCOUNT-equity peak/drawdown series from Phase 4 (`AccountEquitySnapshot`) remains the risk engine's series; analytics drawdown is the trade-based realized curve — both are labeled and never conflated.

## 5. Worked example (unit-tested)

Trades: +100, +50, −80, +0.001 (BE), R recorded: 2, −1, 0.5 →
wins 2, losses 1, BE 1; win rate 66.67% (incl-BE 50%); GP 150; GL 80; PF 1.875; expectancy (2/3)·75 − (1/3)·80 = 23.33; avg R 0.5; total R 1.5; max drawdown 60 (60% of the 100 peak).
