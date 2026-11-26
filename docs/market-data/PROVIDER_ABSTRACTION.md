# Provider Abstraction

**Phase 16 — spec §3** (`provider-types.ts` + `service.ts` descriptors)

Capability metadata is EVIDENCE-BASED — a capability is listed only when the
implementation in this repo actually performs it:

| Provider   | Type                                   | Verified capabilities                                                                          | Timeframes                    | Symbols          | Credentials                         |
| ---------- | -------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------- | ---------------- | ----------------------------------- |
| mt5        | MT5_AGENT (Phase 6, read-only)         | QUOTES_BID_ASK, HISTORICAL_CANDLES, INSTRUMENT_METADATA, SPREAD, MARKET_STATUS, BROKER_SYMBOLS | M1 M5 M15 M30 H1 H4 D1 W1 MN1 | 7 FX + metals    | agent token (hashed, DB)            |
| deriv      | WEBSOCKET_PUBLIC (verified 2026-10-29) | HISTORICAL_CANDLES, TICK_STREAM                                                                | M1 M5 M15 M30 H1 H2 H4 D1 W1  | 7 FX majors      | none (public), optional PAT         |
| twelvedata | REST_LIMITED                           | HISTORICAL_CANDLES                                                                             | M1…MN1                        | 7 FX majors      | TWELVEDATA_API_KEY (8/min, 800/day) |
| csv        | CSV_IMPORT                             | HISTORICAL_CANDLES                                                                             | all 18                        | all 11 canonical | none                                |

Runtime field: `WORKER` providers (deriv/twelvedata) are constructed ONLY in
the worker; `BOTH` (mt5) serves persisted Phase 6 tables to the web path;
`IMPORT` (csv) is file-based. Health per provider records connection state,
last success/error, latency, requests-today (ProviderHealth + event log).
