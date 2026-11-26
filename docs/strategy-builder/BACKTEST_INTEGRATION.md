# Backtest Integration

**Phase 13 — spec §14 — reuse the Phase 11 engine, no competing engine**

## Flow

```
runStrategyBacktestAction(strategyId, version?, datasetId, dates, risk%)
  → load FROZEN version definition (validateDefinition gate)
  → load dataset (ownership-checked) + aggregate HTF candles (exact factors)
  → compileStrategy(def, `custom:<id>:v<n>`, { htfCandles })
  → registerCompiledStrategy  (Phase 11 STRATEGY_REGISTRY injection)
  → executeBacktest(...)      (the VERIFIED Phase 11 runner)
  → unregisterCompiledStrategy (always — finally)
```

The compiled `decide()` maps builder semantics onto the engine contract:

- Entry: evaluates the direction's rule tree at bar close → `ENTER_LONG/SHORT`
  with resolved SL/TP (ATR/structure/FVG/swing references with documented
  fallbacks); `minRR` enforced before emitting (below → `NO_ACTION` with the RR
  value in the reason).
- Exits (§7 — ONLY simulator-modelable actions): `REDUCE_POSITION` partials at
  R-multiples (fractions of the REMAINING volume), time exit, session-close exit
  (fires right after the session ends), opposite-signal exit (evaluates the
  opposite tree). Breakeven/trailing are NOT offered — the simulator cannot
  modify a stop after entry.
- Everything the simulator owns stays owned: next-bar-open fills with spread +
  adverse slippage, SL/TP fills at levels, commissions, session/news blackout
  filters, and the risk gates (sizing, daily loss, drawdown, concurrent
  positions) that ALWAYS override strategy output (§21).

## Preview before backtesting (§14)

`previewStrategyAction` evaluates the definition over the last ≤1000 bars of a
dataset and returns pass-bar counts, missing-data counts and up to 5 sample
signals with full per-condition evidence — the sandbox step between "validate"
and "run a backtest". Historical data only; nothing live.

## Data requirements surfaced up-front

Dataset-level validation (`INSUFFICIENT_DATA`) rejects datasets shorter than
the indicator warm-up plus evaluation room, and warns when the configured HTF
aggregation yields < 60 candles before the run is attempted.
