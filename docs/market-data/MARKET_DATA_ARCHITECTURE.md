# Market Data Architecture

**Phase 16 — spec §2**

```
Consumers (dashboard, scanner, strategies, backtesting, replay, monitoring,
planner, calendar, journal, alerts, AI) — read ONLY the service
        ↓
MarketDataService        src/lib/market-data/service.ts
  ├─ mode WORKER: live fetch via verified Phase 26 provider classes
  ├─ mode WEB:    unified store + cache ONLY (repo rule: the web path never
  │               constructs a market provider — AGENTS.md)
        ↓
Provider Registry & Routing   (§4 registry + §13 failover, routing.ts)
  MT5 (Phase 6 tables) · Deriv (public WS) · TwelveData (REST, rate-limited) · CSV import
        ↓
Normalization     instruments.ts (canonical + suffix mapping) · timeframes.ts
        ↓
Validation        quality.ts (§11) — every rejection has a reason
        ↓
Cache             MarketDataCache (§15, TTL/timeframe-aware, labeled staleness)
        ↓
Persistence       MarketCandle unified store (canonical, tf, provider, UTC)
```

Modules stay decoupled from providers: they call `getCandles/getDataQuality/
getInstrumentSpecification/getAvailableSymbols/getProviderStatus` and receive
typed envelopes carrying §8 metadata (provider, source symbol, freshness,
quality, complete-candle flag, cache decision, fallback source, staleness
warning). Risk-sensitive consumers gate on `isUsableForRisk()` (§12).
