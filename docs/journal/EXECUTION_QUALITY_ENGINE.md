# Execution Quality Engine

**Phase 15 — spec §8** (`classifyExecutionQuality()` + `ExecutionQualitySnapshot`)

Transparent score starting at 100 with per-factor deductions and a persisted
factor list (each factor: value, impact POSITIVE/NEUTRAL/NEGATIVE, points,
detail):

| Factor                    | Deduction rule                                             |
| ------------------------- | ---------------------------------------------------------- |
| Entry deviation (§4)      | > 0.15% → −20; 0.05-0.15% → −5                             |
| Exit vs planned target    | away from target → −15                                     |
| Slippage                  | > 3 pips → −15; 1-3 → −5                                   |
| Spread vs symbol typical  | ratio > 2 → −10 (baseline wired from specs when available) |
| Stop-loss compliance      | not respected → −25                                        |
| Take-profit compliance    | not followed → −10                                         |
| Position-size compliance  | risk beyond plan (±5%) → −25                               |
| Plan adherence (§4 score) | deviated → −20                                             |

**Classification**: ≥ 90 EXCELLENT · ≥ 75 GOOD · ≥ 55 ACCEPTABLE · < 55 POOR ·
`INSUFFICIENT_DATA` when ≤ 1 factor was known (§21 missing-data path).

**Outcome independence (§8 exactly)**: profitability is NOT a factor — a
losing trade executed per the plan remains EXCELLENT; a winner that violated
the plan cannot be. The note attached to every result states this. Snapshots
are upserted per trade and reused by analytics (§9 execution behavior) and the
coaching engine (§13).
