# Provider Registry

**Phase 16 — spec §4/§17** (`ProviderRegistry` table + settings UI)

Per-user registry rows store: enabled, priority (1-20), failover policy,
polling interval, and symbol/timeframe selections. Saving DROPS any symbol or
timeframe the provider does not actually support (validated against the
capability descriptors — §3 "do not claim unverified support").

**Credentials**: registry rows NEVER contain secrets. Providers reference env
var NAMES; the service checks `Boolean(process.env[key])` server-side and the
UI shows only presence ("configured / missing: TWELVEDATA_API_KEY"). Test
connection runs server-side (MT5 = Phase 6 table freshness; Deriv = REST
credential check on the public API; TwelveData = one minimal priced probe,
result recorded to ProviderHealth) and rate-limited (10/10min).
