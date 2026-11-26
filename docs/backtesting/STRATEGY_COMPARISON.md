# Strategy Comparison

**Phase 11 — spec §15 — fair multi-run comparison**

`compareRunsAction` (2–6 user-owned runs) returns a metric matrix:
net return, net profit, profit factor, win rate, expectancy, average R, max
drawdown, total trades, cost impact, max consecutive losses, monthly returns.

## Fairness warnings (generated, tested)

The comparison lists material differences instead of hiding them:

- different date ranges → "performance is not directly comparable"
- different instruments / timeframes
- different starting balances → percentages comparable, absolutes not
- different spread/cost assumptions → cost impact not comparable
- different data sources (MT5 sync vs CSV import)
- different risk settings → results may reflect risk policy, not the strategy

## Presentation rules (§15)

- **No single metric crowns a winner** — the UI shows the note explicitly.
- Comparisons include cost impact and drawdown next to returns, so a
  high-return/high-drawdown run is not visually privileged.
- Monthly returns are listed per run for consistency judgment.

## Overfitting reminder

Every comparison page repeats the warning: optimized historical parameters are
fitted to the past; verify parameter stability and out-of-sample behavior
before trusting a "winner" (see OPTIMIZATION_AND_OVERFITTING.md).
