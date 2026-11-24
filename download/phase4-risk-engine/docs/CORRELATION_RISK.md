# Correlation Risk

**Phase 4 · Module: `src/lib/forex-risk/correlation.ts`**

---

## 1. Data interface — no fake market data (§10)

The engine consumes **only** the `CorrelationSeriesInput` interface:

```ts
{ symbol: string; returns: number[]; asOf: Date; source: string }
```

A future market-data provider (MT5 bridge, OHLC feed) supplies historical price-return series. Phase 4 ships **no provider**, so the server reports correlation as _inactive_ (an explicit assumption on every evaluation) — no coefficients are ever invented. The engine is fully built and unit-tested, and activates the moment a provider supplies series.

## 2. Pearson correlation

`pearson(x, y)` — textbook formula over the aligned windows:

```
r = Σ(xi−x̄)(yi−ȳ) ÷ √(Σ(xi−x̄)² × Σ(yi−ȳ)²)
```

Clamped to [−1, 1]. Returns `null` (→ `INVALID_SERIES`) for: length mismatch, non-finite values, zero variance (constant series). Returns a coefficient only when both series carry ≥ `minObservations` finite observations.

**Data-quality gates (strict):** a series containing non-finite values is marked `INVALID_SERIES` and never silently repaired; short series yield `INSUFFICIENT_DATA` with a null coefficient.

## 3. Configuration

| Option                                     | Meaning                                                               |
| ------------------------------------------ | --------------------------------------------------------------------- |
| `lookback`                                 | Trim every series to its last N observations                          |
| `minObservations`                          | Below this → `INSUFFICIENT_DATA`                                      |
| `correlationThreshold` (profile, nullable) | \|r\| ≥ threshold ⇒ the pair counts as correlated; disabled when null |

## 4. Concentration groups

Qualifying pairs are merged (union-find) into groups. A group with **≥ 2 open positions** on its symbols fires `CORRELATION_CONCENTRATION` with `{ symbols, weakestCoefficient, openPositions, threshold, observations }`. Direction-aware warnings distinguish:

- same-way positions → "concentrated directional exposure";
- opposing positions with \|r\| ≥ threshold → "**negative correlation does not guarantee protection**".

## 5. Honest caveats (§10 "Important" — carried on every pair result)

> Correlation is historical and not constant: positive correlation is not identical risk and negative correlation does not guarantee protection — a warning, not a hedge calculation.

Every pair result carries: status, coefficient (or null), `observationsUsed`, `lookbackApplied`, `dataTimestamp`, `sources`, the caveat, and the concentration warning when applicable.

## 6. Test fixtures (all unit-tested)

Perfect +1 / −1 / hand-computed 0.8 (`x=[1..5]`, `y=[1,3,2,5,4]`); weak pairs (< 0.7) produce no groups; insufficient data invents nothing; NaN/constant series → `INVALID_SERIES`; lookback trimming verified.
