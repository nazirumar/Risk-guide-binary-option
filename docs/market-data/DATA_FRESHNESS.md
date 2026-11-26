# Data Freshness

**Phase 16 — spec §12** (`classifyFreshness` + `isUsableForRisk`)

Per symbol/timeframe/provider: last success, connection state, latency and
request counts live in `ProviderHealth`; candle age is computed per series.

Timeframe-aware thresholds (`defaultThresholds(expectedIntervalMs)`): base =
max(15s, min(interval, 5min)); LIVE ≤ 1×, FRESH ≤ 4×, DELAYED ≤ 12×, else
STALE; `connected=false` → DISCONNECTED; no data → UNKNOWN. A stale quote is
NEVER displayed as live: envelopes carry `stalenessWarning`, the health
center colors freshness per class, and risk-sensitive consumers call
`isUsableForRisk(freshness, quality)` to REJECT stale/invalid data (tested).
Worker feed failures raise `FEED_DISCONNECT` CRITICAL alerts + health events
(§16), with RECOVERED events when the feed returns.
