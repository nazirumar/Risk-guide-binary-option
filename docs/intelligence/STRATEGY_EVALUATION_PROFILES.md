# Strategy Evaluation Profiles

**Phase 9 — spec §6**

## Templates (examples, never mandatory systems)

| Strategy        | Weight emphasis                          | Special config                                           |
| --------------- | ---------------------------------------- | -------------------------------------------------------- |
| ICT             | LIQUIDITY 16, SESSION 8                  | `mandatoryEvidence: ["LIQUIDITY_SWEEP_OR_MSS"]`, minRR 2 |
| SMC             | STRUCTURE 16, LIQUIDITY 14               | `mandatoryEvidence: ["STRUCTURE_ALIGNMENT"]`, minRR 2    |
| Trend following | HTF_BIAS 20, STRUCTURE 16                | minRR 1.5                                                |
| Breakout        | VOLATILITY 8, STRUCTURE 16, LIQUIDITY 14 | minRR 1.5                                                |
| Reversal        | LIQUIDITY 18, STRUCTURE 14               | LIQUIDITY added to critical categories, minRR 2          |
| Range trading   | ENTRY 16, VOLATILITY 8, HTF_BIAS 8       | minRR 1                                                  |
| Custom          | balanced defaults                        | —                                                        |

Base weights (overridden per template): HTF_BIAS 15, STRUCTURE 15, LIQUIDITY 12,
ENTRY 12, RISK 12, RR 12, NEWS 8, SESSION 6, VOLATILITY 4, CONFLUENCE 4.

## User capabilities (all ownership-checked)

- Create / rename / re-type profiles (unique name per user).
- Duplicate ("(copy)" naming) and archive (soft delete).
- Restore defaults — creates owned copies of missing templates, never clobbers.
- Configure per-category weights (0–100; `{}` inherits the base set; all-zero is
  rejected), disabled categories, minimum score %, classification thresholds
  (must descend), mandatory evidence codes, critical categories, dependency
  rules, min RR, warning threshold, staleness warning, max spread.

## ICT/SMC evidence objects (§6)

`FVG`, `ORDER_BLOCK`, `BREAKER_BLOCK`, `PREMIUM_ZONE`, `DISCOUNT_ZONE`,
`SESSION_TIMING`, `HTF_ALIGNMENT`, `SIGNAL_CONFIRMATION` — supplied as
confirmations with a direction and provenance; the entry analyzer counts the
aligned ones and flags the opposing ones.

Mandatory-evidence matchers: `LIQUIDITY_SWEEP_OR_MSS` (a sweep or MSS must be
present) and `STRUCTURE_ALIGNMENT` (any structure event); custom codes match by
substring against evidence codes. A missing mandatory item → NO_TRADE regardless
of score.

## Storage

`SetupEvalProfile` (per-user, Zod-validated JSON for weights + config). Every
evaluation snapshot freezes the profile it ran under (`profileSnapshot`), so
later edits never rewrite history (§11).
