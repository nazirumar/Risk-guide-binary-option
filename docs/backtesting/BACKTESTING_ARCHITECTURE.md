# Backtesting Architecture

**Phase 11 — Forex Backtesting & Strategy Performance Lab (spec §3)**

## Modules (all pure except the orchestrator)

```
Data Engine        src/lib/backtesting/data-quality.ts + csv.ts + server/lib/backtesting/datasets.ts
Strategy Engine    src/lib/backtesting/strategies.ts + indicators.ts (ICT/SMC blocks)
Execution Sim      src/lib/backtesting/simulator.ts (chronological, no look-ahead)
Position/Portfolio inside the simulator (balance/equity/margin state, §11)
Risk Integration   simulator riskGate + Phase 3 sizing engine + Phase 3 margin
Analytics Engine   src/lib/backtesting/analytics.ts
Orchestrator       src/server/lib/backtesting/runner.ts (+ actions §18)
```

Strategies are PURE functions of an engine-built context — no DB, UI or broker
coupling. Custom strategies = implement `StrategyDefinition` + register (no
user-submitted code is ever executed, §19).

## Determinism

Same candles + same config snapshot → identical trades/metrics (tested). All
inputs are explicit: dataset id + date window, frozen config snapshot, resolved
instrument spec, static rate provider.

## Data flow

```
Dataset (MT5 sync copy | CSV upload) → BacktestCandle (UTC, validated)
  → loadCandles(window) → runSimulation (candles, config, spec, rates)
  → SimTradeRecord[] + EquityPoint[] + skips/warnings/assumptions
  → computeAnalytics (server-side ONLY — client metrics never trusted, §18)
  → BacktestRun (status, results, assumptions, warnings, dataQuality)
    + BacktestTrade rows + BacktestEquityPoint rows
```

## Honesty rules

- No future candles reach the strategy (structural slice [0..i], probe-tested).
- Ambiguous intrabar SL/TP → STOP fills first; the ambiguity is counted and
  displayed with results.
- Spread/slippage/swap are ESTIMATES — every run persists its assumptions text.
- Metrics return null when undefined (small samples get explicit warnings).
- No performance claim anywhere implies a real edge; no live broker validation.
