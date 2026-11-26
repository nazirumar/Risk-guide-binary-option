# Confluence & Conflicts

**Phase 9 — spec §7**

## Evidence classification

| Type            | Detection                                                           | Effect                                                    |
| --------------- | ------------------------------------------------------------------- | --------------------------------------------------------- |
| **Independent** | An observation not present in any correlated group or duplicate set | Counts fully toward the CONFLUENCE category score         |
| **Duplicate**   | Same code + same message (identical observation entered twice)      | Reported; counted once                                    |
| **Correlated**  | Matches an enabled dependency rule                                  | Grouped — one narrative, not two confirmations            |
| **Conflicting** | Category contradictions + cross-category checks                     | Reduces the category score; CRITICAL ones cap the outcome |
| **Missing**     | Required evidence absent (incl. profile `mandatoryEvidence`)        | Listed honestly; mandatory gaps → NO_TRADE                |

## Dependency rules (configurable per profile, §7)

- `BOS_MSS_SAME_DIRECTION` — BOS and MSS in the same direction are ONE structural
  narrative (the strongest counts; the other is downweighted).
- `SWEEP_MSS_SEQUENCE` — sweep → MSS is a single correlated sequence.
- `HTF_BIAS_AND_ALIGNMENT` — the HTF_ALIGNMENT confirmation duplicates HTF_BIAS.

Rationale: BOS and MSS may describe the same break seen from two lenses; counting
them separately would double-credit one condition (§7: "Do not double-count
multiple observations of the same underlying condition").

## Conflicts and their severity

- **CRITICAL** (caps the outcome to NO_TRADE): risk-engine BLOCK; news blackout;
  conflicts inside the profile's `criticalCategories`; structural opposition
  (HTF_BIAS/STRUCTURE/LIQUIDITY CONFLICTED).
- **WARN** (reduces scores, may demote a candidate to WITH_WARNINGS): HTF bias
  against direction; excessive spread; poor RR; stale data; unconfirmed sweep;
  opposing liquidity; premium/discount chasing.

Every conflict carries a human-readable explanation of WHERE it came from and
WHAT it affects (shown verbatim in the dashboard's confluence panel).
