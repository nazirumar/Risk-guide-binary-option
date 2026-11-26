# Strategy Correlation

**Phase 14 — spec §11** (`computeCorrelations()` in `robustness/analysis.ts` + `correlationAnalysisAction`)

## Four lenses (all computed per pair)

1. **Return correlation** — Pearson r over SYNCHRONIZED DAILY returns with
   pairwise-complete observations (missing days and unequal ranges handled
   correctly; correlation is `null` below `minOverlapDays` (default 20) with an
   explicit issue line — §11 honesty).
2. **Trade-time overlap** — share of days where BOTH strategies had open
   trades, split into same-direction and opposite-direction overlaps.
3. **Signal correlation** — Jaccard of entry-day sets.
4. **Currency/instrument exposure** — via the attribution engine's currency
   split and the risk snapshot's concentration shares.

## Verdicts (§11: direction ≠ diversification)

- |r| < 0.3 → low; 0.3–0.7 → moderate; ≥ 0.7 → "HIGH return correlation —
  limited diversification"; r < 0 → negative.
- Explicit §11 rule, tested: two strategies with OPPOSITE trade directions but
  identical return series still classify as HIGHLY correlated — differing
  directions alone never imply diversification, and high trade-time overlap is
  flagged even when r is low ("check shared-currency exposure").

## Inputs

Built from a completed portfolio simulation: per-strategy daily return series,
open-trade day→direction maps, and entry-day sets — all derived from the same
persisted trade snapshot the attribution engine uses.
