# FVG Analysis

**Phase 12 — spec §9 — configurable fair-value-gap detection**

## Definition (documented, §9)

Three-bar pattern: **bullish FVG** when `candles[i+1].low > candles[i-1].high`
(gap = `[candles[i-1].high, candles[i+1].low]`); **bearish FVG** mirrored
(`candles[i+1].high < candles[i-1].low`). The gap records formation time,
boundaries, midpoint, size (points) and direction.

## Configurable

- `minGapPoints` — minimum gap size (points) filter.
- `fillDefinition`: `MIDPOINT_TOUCH` (gap counts FILLED once price trades to
  the midpoint) or `FULL_TRADE_THROUGH` (price must traverse the whole gap).
- `maxGaps` — bounded output.

## Statuses as-of the analysis index (§9 blind rules)

`UNFILLED → PARTIAL → FILLED` and `INVALIDATED` (a CLOSE beyond the far
boundary). `filledRatio` (0–1) tracks how much of the gap has been traded back
into. All statuses are computed STRICTLY from candles ≤ endIndex:

- at the formation index the gap is UNFILLED even if a later candle fills it
  (tested — the fill candle is invisible at that index);
- invalidation requires a VISIBLE close beyond the boundary;
- re-analysis at a later index never rewrites earlier output (no repainting).

## Blind replay

The workspace/replay actions clamp the analysis index, so a gap's future fill
or invalidation is never exposed during blind replay; the zone opacity in the
UI reflects the CURRENT visible status only.
