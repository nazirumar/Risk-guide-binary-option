# Historical Replay

**Phase 11 — spec §14 — candle-by-candle replay with future data hidden**

## How it works

`getReplayDataAction({ datasetId, endIndex, window, strategyKey? })` returns
**only candles[start..endIndex]** (≤ 600 bars, ownership-checked). Future
candles never leave the server until the user steps into them — there is
nothing to hide client-side.

- **Step forward / back**: `endIndex ± 1` re-fetches a fresh window ending at
  the new index — backward steps reconstruct state deterministically (tested).
- **+10 jump / jump-to-candle** for navigation.
- **Speed control**: 1 / 3 / 10 bars per second while "playing"; pausing stops
  the timer.
- **Strategy overlay**: the decision AT the current candle is computed from
  the same pure strategy engine with the same visible-only window (NO_ACTION /
  ENTER / reason / proposed SL/TP). Manual analysis mode (no strategy) is the
  default.
- **Candlestick chart**: responsive SVG (open/high/low/close colored bodies +
  wicks).

## Guarantee

The replay uses the SAME `StrategyContext` construction as the simulator —
candles are sliced to `[0..index]` — so a strategy cannot see beyond the
current bar in replay either (spec §14: "Do not reveal future data to the
strategy or simulation before the current replay point").

Replay is ANALYSIS ONLY: it never places orders and never modifies datasets.
