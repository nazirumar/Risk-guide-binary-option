# Portfolio Monitoring

**Phase 10 — spec §4C — opt-in per user (`portfolioMonitoring`)**

## Aggregates (across the user's ACTIVE MT5 accounts)

Total open positions, total floating P&L, total open risk, per-symbol open-risk
share, directional share (long vs short), account count — expressed in a base
currency (the first account's currency).

## Currency conversion rules (§4C — strict)

- Conversion uses the EXPLICIT rate table built from the existing Phase 6
  reference-rate provider (`buildReferenceRateProvider`); direct or inverse
  quotes only.
- A missing rate **excludes that account from the totals and raises a
  DATA_QUALITY detection** (`CONNECTION_STALE:portfolio-rates`) naming the
  currencies. Totals become `null` when any account is unconvertible — partial
  sums pretending to be complete are never shown, and equivalence is never
  assumed.

## Concentration detections

| Detection                 | Condition                                                       | dedupeKey                        |
| ------------------------- | --------------------------------------------------------------- | -------------------------------- |
| Portfolio open risk       | aggregate risk ≥ `limitPercent` of total equity                 | `OPEN_RISK:portfolio`            |
| Symbol concentration      | one symbol ≥ `symbolConcentrationPercent` of total open risk    | `OPEN_RISK:concentration:SYMBOL` |
| Directional concentration | one direction ≥ `symbolConcentrationPercent` of total open risk | `OPEN_RISK:direction:LONG`       |

Open-risk attribution: the Phase 4 per-account open-risk amount is distributed
proportionally across that account's positions; without a usable amount the
directional/concentration checks mark themselves unknown rather than guessing.

## Binary Options separation (§15)

Portfolio aggregation reads ONLY MT5 accounts (`Mt5Account` rows). Binary
Options stakes/payouts/expiries are different models with different math and
are never mixed into Forex exposure, margin or pip risk.
