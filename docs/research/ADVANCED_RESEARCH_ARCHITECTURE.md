# Advanced Research Architecture

**Phase 12 — Advanced Strategy Research, Market Replay & Visual Trade Analysis (spec §2)**

## Layering

```
Pure analysis engine     src/lib/research/{structure,sessions,liquidity,fvg,order-blocks,
                         aggregate,dealing-range,types}.ts — every function takes an
                         explicit `endIndex`; NO function reads past it (blind-safety
                         is structural, §20).
Server orchestration     src/server/lib/research/replay.ts (blind-safe windows, sessions)
                         + src/server/actions/research.ts (all §20 APIs).
Charting                 src/components/research/ResearchChart.tsx — custom SVG
                         candlestick component (pan/zoom/crosshair/candle-select/OHLC
                         legend, dark theme, responsive) with overlay layers.
Pages                    /app/forex-research (dashboard), /chart (workspace),
                         /replay (blind replay), /review?runId&seq (trade review).
Persistence              ResearchSession / ResearchDrawing / ResearchNote /
                         SimulatedTrade (additive models).
```

## Why a custom chart component

recharts (present in the repo) has no candlestick, pan, zoom, crosshair or
drawing layers; the spec explicitly allows evaluating alternatives (§3). The
workspace uses a purpose-built SVG component instead of replacing the whole
chart library — recharts remains in use by the Phase 11 results dashboard.

## Blind-safety model (§4/§20 — the most important invariant)

1. `restoreReplaySessionAction` / `stepReplayAction` return ONLY candles up to
   the session cursor (`currentIndex`) — future candles never leave the server.
2. `analyzeMarketAction` / `explainStrategyAction` clamp `endIndex` SERVER-side
   against `clampIndex` / the session's cursor in BLIND mode.
3. All analysis primitives take `endIndex` — statuses (FVG fills, OB mitigation,
   sweeps) are computed strictly from visible candles; re-analysis at a later
   index never changes earlier output (no repainting — tested).
4. Frontend hiding is never the only protection.

## Data flow

```
BacktestCandle (Phase 11 store) → loadDatasetCandles (ownership-checked)
  → sliceWindow (blind-clamped) → ResearchChart overlays
  ← analyzeMarketAction (structure/liquidity/FVG/OB/sessions, server-side)
ReplaySession {cursor, mode, speed, strategy} + Drawings + Notes + SimulatedTrades
```
