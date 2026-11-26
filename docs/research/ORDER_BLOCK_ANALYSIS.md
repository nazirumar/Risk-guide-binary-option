# Order Block Analysis

**Phase 12 — spec §10 — research-grade, configurable, honest**

Order blocks are NOT universally defined (§10). This engine uses ONE documented,
configurable rule — stated on every block:

## Detection rule

The **last opposite-color candle** before a structure break (`structureEventsAsOf`
from the Phase 12 structure engine):

- Bullish OB = last DOWN candle before a LONG break (zone = candle range);
- Bearish OB = last UP candle before a SHORT break.
- **Displacement filter** (configurable): the impulse (break-bar close vs the
  block) must be ≥ `minDisplacementAtr` × ATR — weak impulses produce no block.
- Each block stores its detection rule, the related structure event
  (BOS/MSS/CHOCH + bar), and its displacement multiple.

## Statuses as-of the analysis index (§10 blind rules)

- `ACTIVE` → price has not returned to the zone;
- `MITIGATED` → price traded back INTO the zone (timestamped);
- `INVALIDATED` → a CLOSE beyond the far boundary (timestamped);
- **Breaker** (`breakerMode`, configurable): a mitigated block that is then
  invalidated flips polarity (bullish→bearish) and remains visible as a breaker
  — the failure becomes the new reference zone.

Mitigation/invalidation are computed STRICTLY from candles ≤ endIndex — blind
replay never reveals future mitigation (tested alongside the breaker flip).
