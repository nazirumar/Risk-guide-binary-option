# Market Regime Analysis

**Phase 14 — spec §10** (`regimeStats()` in `analysis.ts` + `regimeAnalysisAction`)

## Deterministic labels — no invented regimes

Regime labels come from documented rules over the VERIFIED Phase 12 research
engine, computed per day on D1-aggregated candles of the simulation's dataset:

| Label                               | Rule (deterministic)                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `TREND_UP` / `TREND_DOWN` / `RANGE` | `analyzeStructure` regime on the trailing ~30-day window (strength 2 swings)                                                |
| `HIGH_VOL` / `LOW_VOL`              | today's true range at the ≥80th / ≤20th percentile of the dataset's daily ranges (needs ≥ 20 days, else unavailable)        |
| `NEWS_DAY`                          | reserved label — surfaced when a Phase 8 high-impact event falls on the entry day (wired through the calendar when present) |

A trade inherits the labels of its ENTRY day (trend + vol + news can coexist).
Days with insufficient history are **excluded and reported** — trades on them
are counted in `unlabeledTrades` with an explicit issue line, never silently
assigned a regime (§10).

## Per-regime report (§10 checklist)

Trades, wins, win rate, profit factor, expectancy, net P&L, average R for each
present regime — identifying exactly which environments a strategy or
portfolio performs poorly in.
