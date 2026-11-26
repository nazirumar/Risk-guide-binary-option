# Market Structure Engine

**Phase 12 — spec §7 — deterministic, no-repaint structure analysis**

## Definitions (deterministic, configurable)

- **Swing high/low** (fractal): bar `i` is a swing high when its high exceeds
  all highs in `[i−strength, i+strength]` (mirrored for lows). **Confirmed at
  `i + strength`** — the window must complete. `strength` is the sensitivity
  parameter (configurable per analysis request).
- **HH / HL / LH / LL**: each confirmed swing is labeled against the previous
  CONFIRMED same-kind swing; the label is visible only once both swings are
  confirmed — labels never repaint into the past (tested).
- **BOS**: a close beyond a previously CONFIRMED swing in the direction of the
  prevailing bias. **MSS / CHOCH**: a break AGAINST the bias; both labels are
  emitted for the same break (same event, either vocabulary).
- **Trend / range / consolidation** (`classifyRegime`): HH+HL majority →
  TREND_UP; LH+LL majority → TREND_DOWN; band width vs mean bar range decides
  RANGE vs CONSOLIDATION; <10 bars → UNDEFINED.
- **Provisional structure**: the unconfirmed extreme inside the last
  `strength` bars is exposed SEPARATELY (`provisional`) — clearly distinguished
  from confirmed swings (§7) and rendered as a candidate, never as fact.

## No-repaint guarantee (tested)

1. A swing is detectable only from `confirmedIndex` onward (asserted at
   `confirmedIndex` and `confirmedIndex − 1`).
2. Analysis at index N is a PREFIX of analysis at any M > N — history never
   changes (`structureEventsAsOf` prefix test).
3. Poisoning future candles does not change past analysis (blind test).
