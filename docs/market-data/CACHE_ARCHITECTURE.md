# Cache Architecture

**Phase 16 — spec §15** (`MarketDataCache` in service.ts + `cachePolicy`)

In-memory, bounded (500 entries, insertion-order LRU), best-effort with safe
fallback when unavailable (try/catch paths — cache failure degrades to the
unified store, never breaks serving). TTL is timeframe-aware: quotes 15s;
candles min(interval, 15min) bounded ≥2s. Decisions: FRESH ≤ TTL · STALE ≤
4×TTL (served WITH age + source labeling) · EXPIRED (refetched/re-read).
`cachePolicy` returns ageMs with every decision so cached data can NEVER
masquerade as live (§15; tested). Invalidation by key prefix
(`cache.invalidate("candles:EURUSD")`). Cached envelopes surface
`cacheDecision`/`cacheAgeMs` and a staleness warning when STALE.
