# Overfitting Detection

**Phase 14 — spec §7** (`classifyOverfit()` in `robustness/analysis.ts`)

## Inputs (evidence-driven)

Sample size, in-sample vs. out-of-sample returns, OOS window consistency, OOS
win-rate / profit-factor / drawdown stability (window st-devs), optimized
parameter count, neighbor-parameter degradation (from sensitivity, §8), and
top-3-trade profit concentration.

## Classification (transparent rules, all tested)

| Class               | Rule                                                           |
| ------------------- | -------------------------------------------------------------- |
| `INSUFFICIENT_DATA` | total trades < minTrades, OR no OOS results at all             |
| `ROBUST`            | score ≥ 85 AND OOS consistency ≥ 60% AND no hard train/OOS gap |
| `MODERATELY_ROBUST` | score ≥ 70                                                     |
| `FRAGILE`           | score ≥ 45                                                     |
| `LIKELY_OVERFITTED` | score < 45                                                     |

Score = 100 − Σ(weights of CONCERN evidence). Evidence items carry
`code / severity (SUPPORTS/NEUTRAL/CONCERN) / weight / message`, e.g.:

- `TRAIN_OOS_GAP`: OOS retains < 50% of in-sample return → weight 45 (hard
  signature); < 80% → 25; retained ≥ 100% → SUPPORTS.
- `OOS_CONSISTENCY`, `WIN_RATE_INSTABILITY`, `PF_INSTABILITY`,
  `PARAM_COUNT` (≥ 4 optimized params), `PARAM_SENSITIVITY` (knife-edge
  neighbor degradation), `DD_VARIATION`, `PROFIT_CONCENTRATION` (top 3 trades).

## Guardrails (§7 exactly)

A high historical profit factor can NEVER produce ROBUST by itself —
classification requires OOS consistency and absence of the hard gap. Every
result embeds the disclaimer: _"The robustness score is a transparent
rule-based research heuristic over historical windows. It is NOT a probability
of future profitability."_
