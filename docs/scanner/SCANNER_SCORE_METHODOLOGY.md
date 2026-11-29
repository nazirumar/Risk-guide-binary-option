# Scanner Score & Ranking Methodology

The scanner score is a **transparency device**, not a probability, expected value, or prediction. A score of 85 means “many independently documented conditions were satisfied under the user’s configured weights”; it does not mean an 85% chance of success.

## Score components

`src/lib/scanner/defaults.ts` defines category weights that sum to 100:

| Category   | Default weight | Meaning                                                 |
| ---------- | -------------: | ------------------------------------------------------- |
| HTF_BIAS   |             14 | Higher-timeframe direction is documented and aligned    |
| STRUCTURE  |             16 | Confirmed as-of structure events support the direction  |
| LIQUIDITY  |             14 | Documented liquidity event or level is relevant         |
| ENTRY      |             12 | Entry confirmation exists on completed candles          |
| RR         |             10 | Reward-to-risk geometry is valid and transparent        |
| SESSION    |              6 | Current session is in the user’s filter                 |
| NEWS       |              8 | Scheduled-event risk is known and acceptable            |
| VOLATILITY |              6 | Volatility context is documented, not assumed           |
| CONFLUENCE |              8 | Independent supporting evidence survives de-duplication |
| STRATEGY   |              6 | Strategy rule tree passes with no `NO_DATA` conditions  |
| DATA       |              0 | Hard gate, never a positive signal                      |
| RISK       |              0 | Hard gate, never a positive signal                      |

PASS evidence contributes up to the category weight. FAIL evidence reduces the contribution. MISSING/PENDING evidence contributes nothing and is listed. Correlated codes are counted once; excluded duplicates are exposed in the result.

## Hard gates (evaluated in order)

1. **Data unusable** (`STALE`, `DISCONNECTED`, `INVALID`, incomplete, or missing) → `INSUFFICIENT_DATA` / `BLOCKED`.
2. **News BLOCK or mandatory news unavailable** → `BLOCKED` / `INSUFFICIENT_DATA`. Never silently ALLOW.
3. **Risk BLOCK** → `BLOCKED`. The scanner cannot override the Phase 4 risk engine.
4. **Risk `INSUFFICIENT_DATA`** → `INSUFFICIENT_DATA`.
5. **Missing required strategy conditions / HTF alignment / structure confirmation** → downgrade to `WATCH`, `NO_TRADE`, or `INSUFFICIENT_DATA` with explicit reasons.

The final decision vocabulary is `TRADE_CANDIDATE`, `TRADE_CANDIDATE_WITH_WARNINGS`, `WATCH`, `NO_TRADE`, `BLOCKED`, `INSUFFICIENT_DATA`.

## Quality bands

Default bands are configurable: `EXCELLENT >= 85`, `STRONG >= 75`, `MODERATE >= 60`, `WEAK >= 40`, otherwise `INVALID`/`INSUFFICIENT_DATA` by gates.

## Ranking

Ranking starts from the transparency score, applies small configurable category bonuses, excludes ineligible risk/data states, and subtracts `correlationGroupBonusPenalty` for candidates beyond `maxConcentrationPerGroup` in the same concentration group (USD majors, crosses, metals, indices, other). Stable tie-break order is `rankScore`, `score`, then id.

## No-lookahead guarantee

Every evidence row records `observedAt`, `source`, and, where applicable, the candle timestamp. Research analyzers receive a visible slice ending at the last **completed** candle and an explicit `endIndex`. The latest forming candle never enters strategy, structure, liquidity, FVG, or order-block evaluation.
