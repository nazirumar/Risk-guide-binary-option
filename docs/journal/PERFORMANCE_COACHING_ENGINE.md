# Performance Coaching Engine

**Phase 15 — spec §13** (`generateCoachingInsights()` + BehavioralInsight)

The deterministic generator is the source of truth. Rules are EVIDENCE-GATED
(both sides of every comparison need adequate samples — group minimum 5,
journal minimum 8 closed trades; nothing is manufactured below that):

1. Early/no-confirmation entries vs confirmed entries (average R comparison).
2. Best-performing session vs the rest (expectancy).
3. Behavior changes after 3+ consecutive losses (violation-rate buckets, §6).
4. Premature exits of winners (mistake frequency).
5. One instrument contributing > 50% of losses against a positive overall net.
6. Most profitable strategy with < 30 trades (insufficient sample warning).
7. Plan-adherence improving between the older and recent half of the window.
8. Top recurring mistake hotspots (≥ 5 occurrences).

Every insight carries ALL 8 required fields: title, explanation, supporting
metrics, sample size, period, evidence level (SUGGESTIVE/MODERATE/STRONG by
sample size), suggested action, and limitations — with the standing disclaimer
"descriptive statistics over YOUR journal data — correlation, not causation;
no guarantee of improved profitability; not financial advice". Insights are
persisted (`BehavioralInsight`, kind DETERMINISTIC) and re-listable.
