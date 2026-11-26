# Rule Condition Catalog

**Phase 13 — spec §5 — the closed condition registry**

The catalog (`src/lib/strategy-builder/catalog.ts`) exposes ~60 condition types
in the spec's A–L categories. Every condition declares: category, label, a
typed parameter spec (number/int/bool/enum with min/max/options — this drives
BOTH the builder UI inputs and validation), an evaluator, and a `describe()`
sentence used by the auto-generated explanation (§9).

## A. Price (19 types)

`priceAbove/Below`, `priceCrossesAbove/Below`, `priceReturnsTo`,
`closeAbove/Below`, `bullBody`, `bearBody`, `wickBodyRatioMin`,
`consecutiveBull/BearCandles`, `engulfingBull/Bear`, `pinBarBull/Bear`,
`rangeBoundaryTouch` (Donchian), `prevCandleHighBreak/LowBreak`.

## B. Market structure (11)

`recentHH/HL/LH/LL`, `bullishStructure/bearishStructure` (regime),
`recentBOS/MSS/CHOCH` (direction param), `confirmedSwingHigh/LowNear`,
`structureShift`, `mtfStructureAligned`. Confirmed-only: labels/events come
from the Phase 12 engine's no-repaint discipline (never provisional).

## C. Liquidity (17)

`sweptPDH/PDL/PWH/PWL/PMH/PML` (completed periods, recency window),
`sweptAsia/London/Ny High/Low` (DST-aware session levels), `equalHighs/LowsPresent`,
`buySide/SellSideSwept`, `sweepAndReclaim`, `sweepAndRejection`,
`distanceToBuy/SellSideLiquidity`.

## D. FVG (8)

`bullish/BearishFvgPresent` (unmitigated-only option), `fvgSizeAbove`,
`priceEnteredFvg` (retest), `fvgMidpointReached`, `fvgRejection`,
`fvgAfterDisplacement` (×ATR), `fvgAgeBelow`, `fvgMitigationStatus`.

## E. Order blocks (7)

`bullish/BearishObPresent` (active-only), `obRetest`, `obMitigationStatus`,
`breakerPresent`, `obStrengthAbove` (displacement ×ATR), `obFvgConfluence`.
Uses the Phase 12 engine's documented rule (last opposite candle before a
structure break ± displacement filter) — the block's own `rule` text states it.

## F. Premium/discount (5)

`priceInPremium/InDiscount` (threshold), `priceAtEquilibrium`,
`rangePositionBelow/Above` — range anchored on the latest CONFIRMED swings.

## G. Indicators (15)

`emaFastAbove/BelowSlow`, `emaCrossUp/Down`, `priceAbove/BelowEma`,
`emaSlopePositive/Negative`, `rsiBelow/Above`, `atrAbove/Below`,
`atrExpansion/Contraction`, `macdPositive/CrossUp` (MACD added to the Phase 11
indicator engine as a deterministic composition of the verified EMA primitive,
12/26/9), `donchianBreakoutUp/Down`. No VWAP (not implemented in the engine —
honestly absent, §5).

## H. Sessions (4)

`inSession`, `notInSession`, `beforeSessionClose`, `sessionOpeningRangeBreak`
— IANA timezones via Intl, DST-correct (Phase 12 engine, tested).

## I. Multi-timeframe (4 + scope mechanism)

Every condition carries a **scope**: `ENTRY` (dataset timeframe), `HTF`
(higher timeframe, aggregated server-side from the SAME dataset, clipped to the
current bar time — never future data), `LTF` (reserved → NO_DATA until
lower-TF datasets exist). Explicit gates: `htfTrendUp/Down`,
`htfEmaFastAbove/BelowSlow`, plus `mtfStructureAligned` (B).

## J. Spread & volatility (2)

`spreadBelow`, `spreadAtrRatioBelow`.

## K. Economic calendar (3)

`noHighImpactNews`, `noMediumImpactNews`, `newsDataAvailable`. When the Phase 8
calendar has NO rows at all the evaluators return **NO_DATA** — the calendar is
never silently treated as empty (§5K). The Phase 11 simulator additionally
enforces the blackout filter on entry fills.

## L. Risk engine (1)

`riskEngineAllows` — surfaces the injected risk-gate result. Hard risk limits
are ALWAYS enforced downstream by the simulator; no rule can override a BLOCK
(§21).

## Extending the catalog

Add a `CondDef` to `catalog.ts` with param specs + evaluator + describe().
The builder UI, validation, and the explainer pick it up automatically; unknown
types in stored/imported definitions are rejected, so the registry stays closed.
