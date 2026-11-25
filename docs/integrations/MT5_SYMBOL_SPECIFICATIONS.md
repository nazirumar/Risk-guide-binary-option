# MT5 Symbol Specifications

**Phase 6 · §9/§10 — broker-aware specs, versioning, validation, fallback**

---

## 1. Why broker-aware specs matter

The Phase 3 calculation engine needs `contractSize`, `pipSize`, `tickSize`, volume bounds — and these are **broker-specific**: XAUUSD may be 100 oz on one broker and 10 oz on another; EURUSD may carry a suffix (`.a`, `.m`, `-ECN`) or a prefix (`m`). Hardcoding "EURUSD" is forbidden by the spec — RiskGuard normalizes symbols through **connection-level mapping rules** instead.

## 2. Symbol mapping (§10)

Rules are configured per connection (agent config mirrors them into `Mt5Connection.symbolMapRules`):

```
suffix:.a          → EURUSD.a  → EURUSD
prefix:m           → mEURUSD   → EURUSD
exact:EURUSD=EURUSD_i  → renames one exact symbol
```

A conservative decoration fallback (only `.`/`-` separated tags) strips unknown suffixes; base symbols are never "guessed" apart. Mapping is support, not a blind rename: the raw broker name is always preserved alongside (`symbolRaw`).

## 3. What is imported

`symbol_info` per symbol: name, description, base/quote currencies, `trade_contract_size`, `digits`, `point`, `trade_tick_size`, `trade_tick_value`, `volume_min/max/step`, `trade_mode`, `margin_initial` — stored as `Mt5SymbolSpec` (unique per `(connectionId, symbol)`), with `version`, `source`, `validationStatus`, `lastValidatedAt`.

## 4. The validation gate (§9: "do not overwrite valid specs")

`validateSymbolSpec` classifies every push:

| Status         | Trigger                                                                          | Effect                                                                                         |
| -------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **REJECTED**   | contractSize/point/tickSize present but ≤ 0 / non-numeric; volumeMin > volumeMax | nothing stored; an existing spec is flagged REJECTED; the counter surfaces in the sync session |
| **INCOMPLETE** | engine-critical fields missing (contractSize, point, tickSize)                   | warning; **the stored valid spec is preserved untouched**                                      |
| **VALID**      | critical fields present + sane                                                   | stored; a meaningful change bumps the version                                                  |

Tested: a push with `trade_contract_size: -5` is rejected outright; a push missing `contractSize` never overwrites the stored spec.

## 5. Versioning (§9)

`specChanges` computes the field-level diff (contractSize, digits, point, tickSize, tickValue, volume bounds, step, tradeMode). A meaningful change:

1. bumps `version` on the current row,
2. writes an `Mt5SpecRevision` (`{version, changes: {field: {from, to}}}`) — the change is **recorded**, not silently applied.

Tested: `contractSize 100000 → 200000` produces version 2 + a revision row; an identical push bumps nothing.

## 6. Historical-calculation behavior (§9 "historical trades retain their spec snapshot")

Journal trades keep their OWN spec snapshot at close time (Phase 3 engine records the spec used in the calculation path). MT5-imported specs feed **live** risk evaluation (via `resolveMt5Spec`, provenance `DB_INSTRUMENT` from the stored broker snapshot) — historical journal calculations are never retroactively rewritten by a spec change. When a live evaluation's spec is missing, the position is **excluded with an explicit reason** (never guessed).

## 7. Fallback behavior

`resolveMt5Spec` falls back to the app's builtin spec table ONLY when the broker push never delivered a spec for that symbol. The fallback is a documented default, not broker data — the risk evaluation reports exclusions/warnings when it happens.
