# Data Quality Engine

**Phase 16 — spec §11** (`quality.ts` + ingest-time validation)

`validateCandles(series, tf, { closureGapMinutes })` checks:

- **Price integrity**: high ≥ max(open, close), low ≤ min(open, close),
  high ≥ low, positive, finite (NaN/Inf rejected) — each violation an ERROR
  with the exact reason.
- **Timestamp integrity**: valid dates, ordering, exact-duplicate detection,
  interval gaps.
- **Continuity**: gaps > 6× timeframe flagged WARNING; **genuine market
  closures are NOT errors** — declare them via `closureGapMinutes` and they
  are accepted (§11). Weekend/holiday context comes from market-hours logic.
- **Statistical anomalies**: >15% single-candle moves, zero volume →
  WARNINGs (verify provider), never silent discards.

Classification: VALID · VALID_WITH_WARNINGS · INVALID · INCOMPLETE · STALE ·
INSUFFICIENT_DATA (empty or <5 candles). `classifyCurrent()` labels the
forming candle INCOMPLETE and stale series STALE. Every rejection/correction
records a reason; INVALID batches are rejected at ingest with a
`MarketDataAlert(kind=INVALID_CANDLE)` — valid data is never auto-discarded.
