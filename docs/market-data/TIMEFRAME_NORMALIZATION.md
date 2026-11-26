# Timeframe Normalization

**Phase 16 — spec §7** (`timeframes.ts`)

18 timeframes (M1…MN1) with `native` flags: provider support is EXPLICIT per
descriptor; M2/M3/M10/M20/H2/H3/H6/H8/H12 exist for aggregation-capable or
CSV data only.

## Aggregation rules (correct + no future leak)

`aggregateCandles(source, target, volumeType, nowMs, sourceTf)`:

- Open = first source open · High = max highs · Low = min lows · Close = last
  source close · Volume = summed source volume (type carried through:
  TICK/REAL/NONE).
- **A source candle participates only when its CLOSE time (open + source
  interval) has passed** — the forming candle is skipped and counted in
  `skippedIncomplete`, so aggregates can never leak future data (§7).
- Non-finite/misaligned rows are counted and skipped.
- Can only aggregate UP (`canAggregate`: target > source, exact multiple);
  aggregation downward is refused.
- Limitation: D1/W1/MN1 buckets are UTC-based (calendar-aware boundaries are
  provider-level; documented).
