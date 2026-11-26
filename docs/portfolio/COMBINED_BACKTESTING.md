# Combined Backtesting

**Phase 14 — spec §5** (`src/lib/portfolio/combine.ts` + `executor.ts`)

## Flow

```
simulatePortfolioAction(portfolioId, datasetId, dates)
  → frozen links (exact builder-strategy versions) + allocation + risk + policy
  → PortfolioSimulation(RUNNING) + PortfolioJob(kind=PORTFOLIO_SIM,
     chunks = links+1, idempotency pre-check)
  → per-link chunks: runOne() → compileStrategy(frozen version, overrides?)
      → registerCompiledStrategy → executeBacktest (Phase 11 engine) → unregister
  → final chunk: load CLOSED trades of every run → combinePortfolio()
  → persist results (metrics/equity/drawdown/rejections/perStrategy) + trades
```

## What the combiner accounts for (§5 checklist)

Simultaneous trades & overlapping positions (shared equity), shared instruments
(symbol concentration cap), shared currencies (currency concentration cap),
available simulated capital (R-sizes on CURRENT portfolio equity), margin
(simplified FX notional/leverage model with a utilization cap), commission /
spread / slippage / swap (attributed from the source runs), partial exits (they
are inside the source runs' realized R), position sizing (Phase 3 engine via
the simulator at link level; portfolio level via R composition), and maximum
portfolio risk (hard open-risk cap).

## Rejections are first-class (§5)

Every blocked entry is persisted with `{time, strategyId, symbol, direction,
reason, detail}` across 11 reason codes (`PORTFOLIO_OPEN_RISK_CAP`,
`PORTFOLIO_DAILY_LOSS_LIMIT`, `PORTFOLIO_MAX_POSITIONS`, `PORTFOLIO_MARGIN_CAP`,
`SYMBOL_/CURRENCY_CONCENTRATION_CAP`, `STRATEGY_MAX_POSITIONS`,
`STRATEGY_DAILY_TRADE_CAP`, `INSTRUMENT_NOT_ALLOWED`, `CONFLICT_POLICY_LOSER`,
`NO_R_MULTIPLE`, disabled-strategy). The dashboard lists them with explanations;
the risk snapshot aggregates cap-hit counts (§12).

## Chunked execution & limits (§17)

40-second wall-clock budget per chunk; the client loops until
`status ∈ {COMPLETED, FAILED, CANCELLED}`; `cancelRequested` stops after the
current chunk; QUEUED/RUNNING dedupe prevents duplicate launches; every chunk
failure marks the job AND simulation FAILED with the server-side error message.
