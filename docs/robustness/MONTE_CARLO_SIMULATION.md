# Monte Carlo Simulation

**Phase 14 — spec §9** (`runMonteCarlo()` in `robustness/analysis.ts` + `runMonteCarloAction`)

## Method

Operates on COMPLETED historical trade results (the realized R-multiples of a
portfolio simulation). Three resampling methods:

- `RANDOM_SHUFFLE` — permutes the historical sequence (order risk),
- `BOOTSTRAP` — resampling WITH replacement,
- `BLOCK_BOOTSTRAP` — overlapping blocks of `blockSize` trades to preserve
  short-term dependence.

Each path walks the resampled sequence with **fixed-fraction R compounding**:
`pnl = equity × riskFraction × R`. Tracks max drawdown (peak-to-trough),
longest losing streak, longest recovery (trades underwater).

## Outputs (percentile distributions, tested)

Final equity and max drawdown at **p5 / p25 / p50 / p75 / p95**; losing streak
and recovery at p50/p95; **probability of breaching the configured drawdown
limit**; share of profitable paths. Caps: 100–10,000 simulations per run.

## Reproducibility (§9/§20 — tested)

The RNG is **mulberry32 seeded** (`src/lib/robustness/rng.ts`): identical seed
→ byte-identical percentile outputs and identical breach probability; a
different seed moves the paths. Every experiment persists
`configSnapshot` (seed, method, assumptions) on `MonteCarloExperiment`.

## Honesty (§9 exactly)

Empty or < 10-trade histories are REFUSED with clear errors (no fabricated
distributions). Every result carries: _"Monte Carlo results depend on the
assumptions (fixed-fraction R sizing, resampled historical outcomes) and on
the quality/length of the historical sample. They are NOT guarantees."_
