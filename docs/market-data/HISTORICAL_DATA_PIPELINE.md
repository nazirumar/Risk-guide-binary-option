# Historical Data Pipeline

**Phase 16 — spec §10** (`CsvImportBatch` + `MarketCandle` + worker mirror)

Unified candle store: one row per (canonical, timeframe, provider, time) —
unique index makes EVERY ingestion path idempotent. Rows carry OHLCV,
documented `volumeType`, spread where available, provider, sourceSymbol,
validation status and import batch id. Timestamps stored UTC; UI renders local.

Paths:

1. **CSV import** (§5C): preview (validate → quality report → first-50 preview
   - blockers) → commit (chunked createMany ×500, `skipDuplicates`, mapping
     auto-created and validated). Bounded: 20 MB / 500k rows.
2. **Worker mirror** (additive): the Phase 26 backfill loop now also persists
   each validated batch into `MarketCandle` via `persistCandlesForWorker`
   (quality-validated at ingest; INVALID batches rejected with an alert and
   NOT stored). Failure of the mirror never breaks the Phase 26-30 pipeline.
3. **MT5**: Phase 6 `Mt5Candle` rows are read through the MT5 adapter (§5A);
   timestamps already normalized UTC by the Phase 6 ingest.

Export: `exportCandlesAction` returns UTC CSV (≤5k rows) from the Health
Center History tab. Trusted data is never silently replaced: unique-key
semantics mean later imports FILL gaps rather than overwrite except for the
exact same (symbol, tf, provider, time) bucket, and validation status is
recorded per row.
