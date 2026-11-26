# Setup Scoring Model

**Phase 9 — spec §4/§5 — formulas, weights, thresholds**

## Weighted score (deterministic)

```
weightedPercent = Σ(score_i × w_i) / Σ(max_i × w_i) × 100     (i = ENABLED categories)
```

- Every category: `score ∈ [0, max]` with `max = 10` (RR uses computed geometry;
  RISK/NEWS wrap their engine outcomes).
- `w_i` = the profile's weight for that category (0–100; defaults 15/15/12/12/12/
  12/8/6/4/4). Disabled categories are excluded from BOTH sums.
- Identical (inputs, profile) → identical output byte-for-byte (tested).
- All arithmetic uses decimal.js or integer-safe math — no floats in money paths (§14).

## Category rules (each deterministic)

| Category   | Score logic                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTF_BIAS   | Aligned = 10; NEUTRAL = 4; opposing = 0 + contradiction. Missing = 0/MISSING. Never inferred.                                                                                                    |
| STRUCTURE  | Aligned events count; ≥2 aligned incl. a break (BOS/MSS/CHOCH) = 10; opposing majority or CONFLICTED alignment = 0/CONFLICTED.                                                                   |
| LIQUIDITY  | SWEEP_CONFIRMED aligned (no opposition) = 10; unconfirmed sweep = 4 + missing "sweep confirmation"; opposing liquidity = ≤2/CONFLICTED. Sweeps are NOT inferred.                                 |
| ENTRY      | Aligned confirmations: ≥2 = 10, 1 = 7, 0 = 4; premium/discount from SUPPLIED range context (long in premium = contradiction); regime mismatch = contradiction; ≥2 contradictions = 0/CONFLICTED. |
| RISK       | Wraps the Phase 4 decision: ALLOW = 10, ALLOW_WITH_WARNING = 6, BLOCK = 0/CONFLICTED. The engine is never re-implemented.                                                                        |
| RR         | RR =                                                                                                                                                                                             | target−entry | /   | entry−SL | on the nearest target (Decimal). ≥3 → 10; ≥2 → 8; ≥1.5 → 6; ≥1 → 5; <1 → 0/CONFLICTED; below profile `minRewardRisk` → 3/WEAK + contradiction. Invalid geometry → 0/MISSING. |
| NEWS       | Wraps Phase 8: ALLOW = 10; ALLOW_WITH_WARNING = 6; INSUFFICIENT_DATA = 3/MISSING + "exposure UNPROVEN"; BLOCK = 0/CONFLICTED.                                                                    |
| SESSION    | LONDON/NEW_YORK = 10; ASIA = 6; SYDNEY = 4 + thin-liquidity contradiction. Derived deterministically from the UTC timestamp when not supplied (disclosed in the explanation).                    |
| VOLATILITY | ATR+spread supplied = 10; one missing = 5; spread > `maxSpreadPips` or VOLATILE regime = contradiction(s); ≥2 = 0/CONFLICTED.                                                                    |
| CONFLUENCE | Independent supporting observations (correlated groups collapsed, duplicates removed) ×2 − 3×critical conflicts − warnings, clamped 0–10.                                                        |

## Classification (configurable thresholds, §5)

`EXCELLENT ≥ excellent(85) > STRONG ≥ strong(70) > MODERATE ≥ moderate(50) > WEAK`;
any critical conflict → `INVALID`; no context → `INSUFFICIENT_DATA`.

## Outcome gates — in priority order (§5)

1. **No market context** → `INSUFFICIENT_DATA` (never dressed up as a scored setup).
2. **Risk engine BLOCK** (invalid size/prices/limits/news-rule block) → `NO_TRADE`.
3. **News BLOCK** (mandatory blackout) → `NO_TRADE`.
4. **Critical conflict** — user's `criticalCategories` (default RISK, NEWS) PLUS
   direct structural opposition (HTF_BIAS/STRUCTURE/LIQUIDITY CONFLICTED) → `NO_TRADE`.
5. **Mandatory profile evidence missing** → `NO_TRADE`.
6. **Score < `minScorePercent`** → `NO_TRADE`.
7. Risk ALLOW_WITH_WARNING / warning conflicts / score < `warningBelowPercent` →
   `TRADE_CANDIDATE_WITH_WARNINGS`.
8. Otherwise → `TRADE_CANDIDATE`.
9. News INSUFFICIENT_DATA or stale data demote a candidate to WITH_WARNINGS.

The default favors capital protection: every ambiguous state resolves to
NO_TRADE / WITH_WARNINGS, and a high score NEVER overrides gates 1–6.
