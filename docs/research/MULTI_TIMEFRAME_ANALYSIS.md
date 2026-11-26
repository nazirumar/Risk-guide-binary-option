# Multi-Timeframe Analysis

**Phase 12 — spec §6 — synchronized layouts with derived timeframes**

## Layouts

1 / 2 / 4 chart panels (`/app/forex-research/chart`). Typical workflow: H4 bias
→ H1 structure → M15 setup → M5 execution. Panels SHARE the visible range:
panning/zooming one chart synchronizes the others (`visibleRange` sync —
"synchronized timeframe navigation where supported").

## Data sources — nothing fabricated (§6)

- A panel whose timeframe EQUALS the dataset's native timeframe loads raw
  candles (`getChartDataAction`, time-range + pagination, ≤1000 per request).
- Other panels load AGGREGATED candles (`getMtfDataAction`) — only when the
  target is an exact multiple of the source (`M5→H1 = 12`, `M15→H4 = 16`…).
  Invalid targets are rejected with an explanation, never approximated.
- `derivedTimeframes()` lists what IS available; the UI only offers those.

## Aggregation method + limitations (documented in the UI)

Simple OHLCV aggregation into UTC-aligned buckets; volume fields sum; partial
buckets at range edges are DROPPED and counted (`droppedPartialBuckets`) —
never fabricated. Limitations: tick-level nuance is not preserved; bucket
alignment is UTC (not broker-midnight); derived candles cannot contain
information absent from the source dataset.

## Tests

`aggregateCandles` exact-factor aggregation, partial-bucket dropping,
invalid-factor rejection, derived chains (`tests/research/research-engine.test.ts`).
