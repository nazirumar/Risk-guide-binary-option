# Security

**Phase 16 — spec §19**

- **Secrets**: provider credentials live in env vars only. The registry and
  every API response expose credential **env var NAMES + presence booleans**
  — never values. Health/latency/error surfaces store sanitized messages
  (≤500 chars). The integration test asserts no token-like strings leak.
- **Server-side only provider calls**: Deriv/TwelveData are constructed
  exclusively in the worker (repo rule); web actions run test-connection
  server-side and rate-limit it (10/10min/user).
- **SSRF prevention**: there are NO user-configurable provider URLs — every
  endpoint is a fixed, verified constant (`wss://api.derivws.com/…`,
  `https://api.twelvedata.com/…`), so private-network/localhost/metadata
  access via user input is structurally impossible. Settings UI stores
  preferences only.
- **Import safety (malicious CSV)**: bounded 20 MB / 500k rows; content is
  parsed as inert text (strict numeric parsing, no eval, no formula
  semantics) — tested with CSV-injection payloads (`=cmd|…`, SQL fragment);
  invalid rows are BLOCKED from import with explicit reasons.
- **Access control**: actions behind `requireUser()`; per-user registry rows;
  alerts resolve with ownership scoping; import batches are per-user.
- **Rate limits**: preview 20, commit 6, test-connection 10, mappings 30 per
  10 min.
- **Audit**: `ProviderHealthEvent` logs CONNECTED/DISCONNECTED/ERROR/
  FAILOVER/RECOVERED/RATE_LIMITED transitions.
