# Performance Attribution

**Phase 14 — spec §13** (`attribute()` in `robustness/analysis.ts` + `attributionAction`)

## Contributions computed

Per strategy, per instrument, per currency (trade split evenly across its two
legs — documented convention), per session (UTC-hour bands), and per regime
(regime attribution rides on the regime engine's labels):

- trades, gross profit, net profit, **fees** (commission + swap + spread +
  slippage — the cost stack Phase 11 already models),
- win rate, profit factor, expectancy, average R,
- max drawdown of the sub-curve (currency space) and recovery factor,
- Sharpe/Sortino at PORTFOLIO level only (daily equity returns, computed in
  `combine.ts`); strategy rows report `null` with the reason — §13 "clearly
  identify undefined or unreliable statistics".

## Reliability disclosure (§13/§14)

Every row carries an explicit `reliability` field: `UNRELIABLE — only N trades
(min 30 for stable statistics)` vs. `N trades`. The dashboard shows the
portfolio sample size in the performance card header ("sample: N trades —
never hidden") and the robustness report repeats it.

## Highlight rollups

Best/worst performers, largest drawdown and risk contributors, and trade
frequency derive directly from the same rows (`byStrategy` sorted by net
profit; risk contributions from `portfolioRiskSnapshotAction`).
