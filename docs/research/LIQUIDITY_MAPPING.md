# Liquidity Mapping

**Phase 12 — spec §8 — levels, sessions, equal highs/lows, sweeps**

## Levels (all computed as-of the analysis index)

| Level              | Rule                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------ |
| PDH / PDL          | High/low of the COMPLETED previous UTC day (never the current one)                         |
| PWH / PWL          | High/low of the completed previous Monday-based UTC week                                   |
| PMH / PML          | High/low of the completed previous calendar month                                          |
| Equal highs / lows | ≥2 confirmed swing extremes within `equalTolerancePoints` (configurable); clusters counted |
| Swing liquidity    | Recent confirmed swing highs (buy-side, above price) / lows (sell-side)                    |
| Session levels     | Asian / London / NY / overlap highs/lows per recent day (see SESSION_ANALYSIS)             |

## Sweeps — evidence-gated (§8)

A level is `swept` ONLY when a visible candle traded beyond it and CLOSED back
inside (wick-piercing + rejection). Before that evidence exists the level shows
unswept — the test asserts `sweptBefore == 0` / `sweptAfter > 0` around the
evidence bar. No retrospective sweep labels.

## Timezones & DST (§8/§12)

Sessions are configured with IANA timezones (`Asia/Tokyo`, `Europe/London`,
`America/New_York`); boundaries are computed per calendar day via
`Intl.DateTimeFormat` offset measurement — **never a fixed UTC offset** (§12).
The test suite covers the Europe/London GMT→BST transition and America/New_York
EST/EDT offsets.

## UI

Levels render as labeled price lines (swept levels gray + dashed); session
levels are listed per day with high/low/swept state; every overlay can be
toggled; recolor/annotate via the drawing toolbar (HLINE/TEXT on top of levels).
