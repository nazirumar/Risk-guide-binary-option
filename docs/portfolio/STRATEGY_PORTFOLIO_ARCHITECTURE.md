# Strategy Portfolio Architecture

**Phase 14 — spec §2/§5/§16/§17**

```
Pure engines            src/lib/portfolio/{allocation,combine}.ts
                        src/lib/robustness/{walkforward,analysis,rng}.ts
Server actions          src/server/actions/portfolio.ts (CRUD, simulation launch,
                        chunk runner, correlation/attribution/regime/risk)
                        src/server/actions/robustness.ts (walk-forward, sensitivity,
                        Monte Carlo, reports)
Chunk executor          src/server/lib/portfolio/executor.ts — the Phase 11 job
                        pattern (client-driven chunks, 40s budget, progress/
                        cancel/idempotency in PortfolioJob)
UI                      /app/forex-strategy-portfolio{,/new,/[id]}
                        /app/forex-robustness{,/[id]}
Persistence             StrategyPortfolio + PortfolioStrategyLink (frozen versions)
                        + PortfolioVersion (immutable composition snapshots)
                        + PortfolioSimulation (+results/trades JSON)
                        + PortfolioJob + WalkForwardExperiment + SensitivityExperiment
                        + MonteCarloExperiment + RobustnessReport — ALL ADDITIVE.
```

## The composition contract (§5 — no competing engine)

Individual strategy trades come ONLY from completed **Phase 11 backtest runs**
(the verified simulator owns fills, spread/slippage/commission/swap, session
and news filters, and per-strategy risk gates). The portfolio combiner then
composes those results chronologically onto ONE shared research account:

- Trade sizing re-expressed in **R**: each trade's realized R-multiple from its
  Phase 11 run × the portfolio's current equity × the link's risk %. Costs are
  attributed by the same ratio that maps source profit onto portfolio profit.
- Portfolio gates bind HARD during composition: combined open-risk cap, daily
  loss cap (advancing on exits too), max concurrent positions, margin
  utilization cap, per-symbol and per-currency concentration caps.
- **Deterministic conflict resolution** (§5 policies): `ALL_SUBJECT_TO_RISK`,
  `PRIORITY` (link priority), `LOWEST_INCREMENTAL_RISK` (smallest risk first).
  Every rejected signal is recorded WITH its reason and detail (§5).
- Floating P/L is not modeled mid-trade — documented assumption.

## Reproducibility (§16)

`PortfolioVersion.snapshot` stores the complete composition (links + frozen
strategy version numbers + allocation result + risk + policy). Every
`PortfolioSimulation.configSnapshot` records the dataset id, date range,
capital, policy, risk and the exact strategy versions. The executor registers
compiled strategies under run-unique registry keys and always unregisters them
(finally). Experiments persist per-window/per-combo results incrementally.
