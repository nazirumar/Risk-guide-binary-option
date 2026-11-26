# Portfolio Allocation Engine

**Phase 14 — spec §4** (`src/lib/portfolio/allocation.ts`)

| Method         | Behavior                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EQUAL`        | Enabled strategies split 100% evenly.                                                                                                                                                 |
| `FIXED`        | User-specified percents used AS percentages; missing percents → ERROR.                                                                                                                |
| `RISK_BASED`   | Weights proportional to each link's risk budget (%/trade).                                                                                                                            |
| `VOL_ADJUSTED` | Inverse-volatility weights from MEASURED historical vol; links without measurement fall back to the measured mean and a WARNING is emitted — nothing is fabricated (§4D/§10 honesty). |
| `CUSTOM`       | Free percents within validated limits.                                                                                                                                                |

## Validation rules (all tested)

- Total allocation **cannot exceed 100%** nor the portfolio cap → `OVER_ALLOCATION` / `OVER_PORTFOLIO_CAP` (ERROR).
- Missing fixed/custom percents on enabled links → ERROR.
- Duplicate strategy links → `DUPLICATE_STRATEGY` (ERROR).
- Unallocated capital is computed and DISPLAYED (never silently re-assigned).
- Zero enabled strategies → `NO_ENABLED_STRATEGIES`.

## Boundaries (§4 honesty)

Allocation is RESEARCH capital for simulation only — clearly labeled in the UI
("not broker capital"). Position sizing at trade time uses the Phase 3 sizing
engine through the Phase 11 simulator; the portfolio risk engine (§12) caps
combined open risk, margin and concentration INDEPENDENTLY of the allocation
percentages, so no allocation configuration can bypass portfolio limits.
