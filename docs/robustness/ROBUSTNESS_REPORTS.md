# Robustness Reports

**Phase 14 — spec §15** (`buildStrategyRobustnessReportAction` / `buildPortfolioRobustnessReportAction` + `/app/forex-robustness{,/[id]}`)

## The 18 sections (§15)

| #   | Section                         | Source                                        |
| --- | ------------------------------- | --------------------------------------------- |
| 1   | Strategy identity + version     | frozen `versionNumber`                        |
| 2   | Instrument & timeframe          | BuilderStrategy meta                          |
| 3   | Historical data source          | datasetId of the runs used                    |
| 4   | Data quality                    | dataset availability checks + warmup notes    |
| 5   | Simulation assumptions          | Phase 11 engine assumptions block             |
| 6   | Training results                | walk-forward per-window best params/objective |
| 7   | Validation results              | per-window validation metrics                 |
| 8   | Out-of-sample results           | per-window OOS metrics + aggregate            |
| 9   | Walk-forward analysis           | summary (consistency, stability, plan issues) |
| 10  | Parameter sensitivity           | neighbor degradation + stability              |
| 11  | Monte Carlo                     | portfolio-level distributions                 |
| 12  | Market regime analysis          | regime stats                                  |
| 13  | Drawdown analysis               | OOS max-DD per window                         |
| 14  | Correlation analysis            | portfolio pairs                               |
| 15  | Portfolio risk                  | snapshot decision + concentration             |
| 16  | Performance attribution         | contribution rows                             |
| 17  | Limitations                     | explicit list incl. §7/§9 disclaimers         |
| 18  | Final robustness classification | class + score + evidence                      |

Strategy reports populate sections 1–10, 13, 17, 18 from the strategy's OWN
completed walk-forward/sensitivity experiments and backtest runs; portfolio
sections (11/12/14/15/16) live on the portfolio report. Empty sections are
`null` with a limitation line — never fabricated (§15/§21 honesty).

## Export

Reports are persisted JSON (`RobustnessReport.payload`), rendered read-only at
`/app/forex-robustness/[id]`, and exportable via the browser (print/JSON) —
reusing existing project capabilities (§15).
