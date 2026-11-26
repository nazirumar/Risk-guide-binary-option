# Historical Data Management

**Phase 11 — spec §4/§5 — datasets, import, quality**

## Sources (provenance stored per dataset)

| Source       | Path                                                  | Notes                                                                                                                                                   |
| ------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MT5_SYNC`   | Phase 6 `Mt5Candle` rows copied into `BacktestCandle` | Worker keeps M5 90d / H1-D 2y; nothing is invented — an empty range fails with a useful message.                                                        |
| `CSV_IMPORT` | Client reads the file → server parses (`parseCsv`)    | 8 MB / 150k-row caps; header-based column mapping (MT5 exports + generic OHLC); timestamps parsed as **UTC** (MT5 `yyyy.MM.dd HH:mm` and ISO accepted). |

`BacktestDataset` stores: symbol, timeframe, source, source detail (mapping,
timezone, rejected rows), candle count, date coverage, **checksum** (duplicate
imports rejected — idempotency, §18), status and the full quality report.

## Data quality (`validateCandleSet`, stored + shown BEFORE running)

- invalid OHLC (non-positive, high below body, high<low), duplicates, ordering issues
- gaps: expected FX weekend closures (Fri ~22:00 → Sun ~22:00 UTC) are tolerated
  per-timeframe; anything else is a **significant gap** and counted
- missing volume / missing spread (reported — never fabricated)
- completeness % (bars present ÷ bars expected by timeframe)
- timezone note: all timestamps are UTC epoch ms

Gaps are NEVER filled with synthetic candles (§4). The run records the quality
report of the ACTUAL simulated window.

## Import UX (`/app/forex-backtesting/data`)

Two-step CSV: **Preview & validate** (row counts, rejected rows with row
numbers, quality report, date coverage) → **Confirm import**. MT5 import picks
a connection + symbol + timeframe + range. Deletion is blocked while runs
reference the dataset (safe removal, §5).

## Candles in the engine

Uniform `Candle { time (UTC ms), open, high, low, close, tickVolume?, realVolume?, spread? }`.
Missing spread under the HISTORICAL model falls back to the configured fixed
spread with a disclosed assumption (§8E).
