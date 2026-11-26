# Premium / Discount Tool

**Phase 12 — spec §11 — dealing-range analysis with explicit anchors**

## Anchors (§11 — nothing automatic is assumed valid)

- **Manual**: click two candles in the workspace — first click sets the HIGH
  anchor (candle high), second the LOW anchor (candle low).
- **Confirmed swings**: `getSwingAnchorsAction` returns the last 20 CONFIRMED
  swing extremes (blind-clamped) as selectable candidates.

The tool does NOT auto-fit every price swing into a dealing range — the user
explicitly defines it, and the UI shows the anchors used.

## Output (`buildDealingRange`)

- equilibrium (50%), premium zone (EQ → high), discount zone (low → EQ);
- optional Fibonacci subdivisions (0.236 / 0.382 / 0.5 / 0.618 / 0.786 — the
  50% IS the equilibrium, drawn once);
- `position`: the current close inside the range (0 = low, 1 = high) — rendered
  as "position x%".

## Rendering

Levels (EQ + fib) overlay the chart as dashed violet lines with labels; the
zone bounds are labeled with the anchors' time + price on selection. A saved
range is reproducible from its two anchor coordinates (time, price, source).
