# Instrument Normalization

**Phase 16 — spec §6** (`instruments.ts` + `SymbolMapping` table)

11 canonical instruments (7 FX majors, XAUUSD, XAGUSD, US30, NAS100) with full
specs (base/quote, pip size, digits, typical spread, kind, market).

## Broker-suffix mapping (EURUSDm / EURUSD.a / EURUSD.pro / XAUUSDm …)

`mapBrokerSymbol()`:

1. exact canonical match → EXACT;
2. strip a KNOWN suffix (M, PRO, A, B, C, I, R, G, Z, MICRO, MINI, CASH, RAW,
   SPOT, SB, ECN) only when the remainder is exactly a canonical symbol →
   SUFFIX_STRIPPED;
3. otherwise → UNVERIFIED with `canonical: null` — **no fuzzy matching on
   purpose**: name similarity never maps (§6).

`validateMapping()` cross-checks provider evidence (digits vs canonical
digits; point must be a power-of-ten fraction ≤ the pip) → VALIDATED /
NEEDS_REVIEW / INVALID with a reason. Persisted mappings live in
`SymbolMapping` (provider, broker, mapping status, validation status+reason,
contract spec fields, trading status) and appear in the Instruments tab.
