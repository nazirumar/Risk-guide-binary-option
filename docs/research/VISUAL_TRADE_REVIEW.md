# Visual Trade Review

**Phase 12 — spec §18 — inspect any Phase 11 backtest trade on its candles**

## Entry points

Per-trade **Review** links on the backtest results trade table →
`/app/forex-research/review?runId=<id>&seq=<n>` (ownership-checked; foreign
runs are denied).

## What the review shows

- Candles around the trade: 48h before entry → 12h after exit (≤1000, bounded);
  window stepping (±120 candles) for chronological walkthrough (§18).
- Markers: entry (direction-colored), exit (diamond with exit reason + P&L);
  SL/TP lines; costs and R-multiple in the summary strip.
- **As-of-ENTRY context (no hindsight)**: structure events/regime, liquidity
  levels (with already-swept flags) and FVGs are computed from candles up to
  the entry index only — the review distinguishes "what was visible" from
  "what happened after".
- Strategy name + version from the frozen run snapshot (§11 immutability).

## Review workflow (§18)

Structured checklist: entry validity, risk respect, execution realism, exit
consistency, evidence at entry, improvements (+ free-form). Answers + tags save
as a `ResearchNote` anchored to `(tradeRunId, tradeSeq)`; previous review notes
are listed and deletable. **Review notes never change trade outcomes** (§18) —
they annotate, they do not alter the immutable run results.
