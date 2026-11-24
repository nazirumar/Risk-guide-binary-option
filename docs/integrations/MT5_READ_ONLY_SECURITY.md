# MT5 Read-Only Security

**Phase 6 · §5/§18 — the strict requirements and how each is enforced**

---

## 1. Capability allowlist (the core control)

`src/server/lib/mt5/readonly-guard.ts` defines `MT5_READ_CAPABILITIES` (connection state, symbol metadata, positions/orders/history reads, market-data copies — 40+ entries) and `MT5_FORBIDDEN_CAPABILITIES`:

```
ORDER_SEND · ORDER_CHECK · POSITION_CLOSE · POSITION_MODIFY · POSITION_OPEN ·
POSITION_CLOSE_BY · ACCOUNT_DEPOSIT · ACCOUNT_WITHDRAW …
```

`assertReadOnlyOperation` throws `Mt5ReadOnlyViolation` on anything outside the allowlist. The **agent collector re-enforces the same guard locally** (`collector._read`): a call to `order_send` raises BEFORE the broker function is ever invoked (unit-tested: the stub proves non-invocation). There are **no execution endpoints** in the web app at all.

## 2. What the integration must never expose — compliance table

| Requirement                                  | Enforcement                                                                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| No order placement/modification/cancellation | capability allowlist (server + agent) + no execution routes                                                                                       |
| No position closing / automated trading      | same — the connector surface has no write verbs                                                                                                   |
| No deposit/withdrawal functions              | `ACCOUNT_DEPOSIT/WITHDRAW` forbidden                                                                                                              |
| No MT5 passwords in RiskGuard's DB           | never transmitted; terminal-managed auth stays local; agent config holds it only if the user opts out of terminal auth (0600 file)                |
| No broker credentials via frontend requests  | the frontend only manages the RiskGuard connection token                                                                                          |
| No remote execution capability               | the agent pushes data; the server never sends commands (the handshake response carries only a boolean `syncNowRequested` flag and config numbers) |

## 3. Authentication & secrets (§18)

- **Connection token**: `rgmt5_<random 24 bytes>`; only its **SHA-256 hash + 10-char prefix** are stored. Shown exactly once (create + rotate). Verification is hash lookup + prefix sanity + status check; revocation sets status REVOKED → all pushes 401.
- **Transport**: HTTPS enforced (agent config rejects non-HTTPS server URLs).
- **Token rotation/revocation**: user actions in the Connection Center; audited (`TOKEN_ROTATE`/`TOKEN_REVOKE`).
- **Rate limiting**: per-connection sliding window (60 pushes/min) → 429 + audit entry.
- **Access audit**: `Mt5AuditLog` (handshake, sync outcomes, denials, rotations) with IP + agent version.
- **Safe logging**: server-side `redactForLog` + agent `RedactingFilter` mask tokens/passwords/logins (login → last-3-digits mask). Unit-tested.
- **Ownership**: every query/action is `userId`-scoped; cross-user actions are structurally impossible and integration-tested (B cannot read/map/rotate/revoke/delete A's connection; B's token cannot ingest A's connection).

## 4. Privacy

Account numbers are masked in the UI (`maskAccountIdentifier` → `******678`) and in logs; broker facts (positions/deals) are stored per-user with unique keys and cascade only from the owner's connection.
