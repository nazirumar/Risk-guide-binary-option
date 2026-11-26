# Strategy Templates

**Phase 13 — spec §13 — six built-in starting profiles**

Templates live in `src/lib/strategy-builder/templates.ts` as pure functions
producing complete `StrategyDefinitionDoc`s. They use ONLY real catalog
conditions and engine-modelable entry/exit config — all six validate `VALID`
in tests. "Use template" creates a NEW user strategy (`source: TEMPLATE:<key>`)
whose rules are fully editable afterwards (categories are labels, §3). All
templates populate BOTH the long and short trees; `entryAction.direction`
selects the traded side (flip it to trade the mirror logic).

| Key                        | Template                         | Rules (long tree)                                                                                                      | Exit profile                                                             |
| -------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `ema-trend`                | **A — EMA Trend**                | fast EMA > slow EMA, slow-EMA slope positive, price above slow EMA, ATR floor                                          | SL 1.5×ATR, 2R target, 50% @ 1R, opposite-signal exit, 120-bar time exit |
| `breakout`                 | **B — Breakout**                 | Donchian up-breakout, volatility expansion, bullish body                                                               | SL 2×ATR, 2.5R, 50% @ 1.5R, 200-bar time exit, London/NY only            |
| `range-reversal`           | **C — Range Reversal**           | Donchian LOW touch, bullish pin bar, RSI < 38                                                                          | SL 1.5×ATR, 1.5R, 96-bar time exit                                       |
| `liquidity-sweep-reversal` | **D — Liquidity Sweep Reversal** | sell-side swept ≤10 bars, sweep-and-rejection, bullish MSS ≤20 bars                                                    | SL 2×ATR, 2.5R, 50% @ 1R, NY session-close exit, news blackout 30m       |
| `mss-fvg-continuation`     | **E — MSS + FVG Continuation**   | HTF(AND: htfTrendUp) + entry(AND: MSS LONG, bullish FVG unmitigated, FVG retest, FVG rejection)                        | SL at FVG boundary (ATR fallback), 2.5R, 50% @ 1R                        |
| `ict-smc`                  | **F — ICT/SMC Confluence**       | HTF bias + discount + sell-side sweep + MSS + FVG + FVG retest + London session + no high-impact news ±30m + risk gate | SL FVG boundary, 3R, minRR 2, 50% @ 1R, NY close exit                    |

Templates are exposed three ways: the library's template cards, `templatesAction`
(full definitions for the API), and `instantiateTemplate(key, name?)` (deep
clone with a custom name — tested for true isolation between instances).
