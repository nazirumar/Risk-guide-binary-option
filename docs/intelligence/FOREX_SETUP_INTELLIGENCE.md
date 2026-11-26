# Forex Setup Intelligence

**Phase 9 — RiskGuard Trade Intelligence & Setup Quality Scoring**

## Purpose

A deterministic, explainable, evidence-driven setup evaluation system for the Forex
planner. It scores EXPLICITLY SUPPLIED evidence with explicit rules, classifies the
setup, and recommends an outcome — while the Phase 4 risk engine remains the sole
authority on whether a trade is acceptable. It is decision-support only: it never
executes trades, never predicts profitability, and never fabricates market data.

## Architecture

```
src/lib/setup-intel/            PURE logic (no DB, no React) — fully unit-tested
  types.ts        categories, evidence inputs w/ provenance, result shapes
  data-quality.ts data-source freshness/missing/stale bookkeeping (§8)
  profiles.ts     Zod schemas + 7 strategy templates + dependency rules (§6/§7)
  analyzers.ts    the six analyzers: context, structure, liquidity, entry,
                  risk (wraps the engine), news/session (wraps Phase 8), RR,
                  HTF bias, volatility, confluence scoring
  confluence.ts   duplicate/correlated/conflicting/missing evidence (§7)
  scoring.ts      weighted scoring, classification, outcome gates (§4/§5)

src/server/lib/setup-intel/evaluate.ts   orchestrator: validation → profile
                  resolution (ownership) → Phase 4 risk engine → Phase 8 news →
                  Phase 7 calc context → scoring → transactional snapshot
src/server/actions/setup-intel.ts        evaluate + profile CRUD/duplicate/
                  archive/restore + history/detail (all ownership-checked)
src/app/api/forex/setup-intel/…          profiles, evaluations, evaluations/[id]
src/components/forex/SetupIntelPanel.tsx the dashboard inside the planner (§10)
```

## Evaluation workflow (§9)

1–8. The trader supplies symbol/direction/entry/SL/targets (the planner's own
state), picks a profile and enters OPTIONAL evidence (regime, HTF bias, structure
events, liquidity observations, ICT/SMC confirmations, session, volatility,
range context) — each with provenance (source, capturedAt, mode).
9–11. The SERVER runs: the risk engine (authoritative) → the Phase 8 news
evaluation → the deterministic scoring engine.
12–14. The dashboard shows every category's score/status/evidence, the confluence
and conflicts, the reused risk numbers, and the final outcome with reasons. 15. The full snapshot persists (append-only, user-owned, audited).

## Honest-data rules (§8)

- Evidence is only what the user supplies or what existing engines produce —
  sweeps/structure/bias are NEVER inferred from unavailable data.
- Every result carries `dataQuality`: status (FRESH/STALE/MIXED_SOURCES/
  MANUAL_ONLY/INSUFFICIENT), per-source ages, missing and stale fields.
- A no-context evaluation returns `INSUFFICIENT_DATA` — RR/risk/news arithmetic
  alone is NOT setup quality.

## What it is NOT

Not a signal service, not AI, not a profitability predictor. "Excellent" means
"the supplied evidence is coherent and complete under this profile's rules" —
nothing more.
