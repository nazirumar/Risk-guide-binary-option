# Portfolio Risk Engine

**Phase 14 — spec §12** (`portfolioRiskConfigSchema` + combine gates + `portfolioRiskSnapshotAction`)

## Limits (all enforced DURING composition, tested)

| Limit                        | Default | Enforcement point                                    |
| ---------------------------- | ------- | ---------------------------------------------------- |
| Max combined open risk %     | 6       | every entry (sum of open risk amounts)               |
| Max daily portfolio loss %   | 5       | every entry; the day reference advances on exits too |
| Max concurrent positions     | 6       | every entry                                          |
| Max margin utilization %     | 80      | every entry (simplified notional/leverage)           |
| Max per-symbol open risk %   | 4       | every entry                                          |
| Max per-currency open risk % | 6       | every entry (both legs of each pair checked)         |

Strategy-level caps (max simultaneous positions, max daily trades, instrument
allow-lists) are enforced INSIDE the portfolio gates — a strategy's own risk
settings can never bypass the portfolio-level caps because portfolio checks run
first and hard (§5/§12: "risk blocks must always override strategy signals").

## Snapshot decision (§12 outcomes)

`portfolioRiskSnapshotAction` returns `ALLOW | ALLOW_WITH_WARNING | BLOCK |
INSUFFICIENT_DATA` based on measured concentration vs. limits, plus:

- currency / instrument / strategy risk-contribution shares,
- a rejection summary (which caps bound, how often),
- notes stating that hard restrictions remained authoritative throughout the
  simulation.

`ALLOW_WITH_WARNING` fires when realized currency concentration approaches the
cap; `BLOCK` is reserved for configurations that violate limits outright
(allocation over-cap, invalid risk config — rejected at creation/validation).
