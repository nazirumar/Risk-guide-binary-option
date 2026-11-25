# Pip and Pip-Value Engine

**Phase 3 — RiskGuard multi-market platform · Modules: `src/lib/forex/pip.ts`, `src/lib/forex/pip-value.ts`, `src/lib/forex/fx-rates.ts`**

---

## 1. Pip and pipette geometry

All geometry derives from the resolved instrument spec — nothing is hardcoded per instrument.

| Quantity                | Formula                                                 |
| ----------------------- | ------------------------------------------------------- |
| Pip distance            | `                                                       | exit − entry | ÷ pipSize` |
| Pipette distance        | pip distance × 10                                       |
| Price distance          | `                                                       | exit − entry | `          |
| Long position movement  | `(exit − entry) ÷ pipSize` (signed; adverse = negative) |
| Short position movement | `(entry − exit) ÷ pipSize` (signed)                     |
| Price at N pips (long)  | `entry + N × pipSize`                                   |
| Price at N pips (short) | `entry − N × pipSize`                                   |

All arithmetic is `decimal.js` (`Decimal`), so no binary floating-point noise enters a pip count.

**Spec §5 examples (also unit-tested):**

| Instrument | Entry   | Exit    | Pip size | Distance                          |
| ---------- | ------- | ------- | -------- | --------------------------------- |
| EURUSD     | 1.08500 | 1.08600 | 0.0001   | **10 pips** (price delta 0.00100) |
| USDJPY     | 150.000 | 150.100 | 0.01     | **10 pips** (price delta 0.100)   |
| XAUUSD     | 1934.55 | 1934.85 | 0.01     | **30 pips** (price delta 0.30)    |

Precision profiles supported: five-digit majors, three-digit JPY pairs, two-digit (or broker-custom) metals, and fully custom `pipSize` specs. `snapToTick()` rounds engine-computed prices onto the broker tick grid (nearest tick, move disclosed); user-supplied prices are never silently modified.

## 2. Pip value

Geometry first (exact spec math, in the **quote currency**):

```
pipValuePerLot(quote) = contractSize × pipSize
```

| Instrument | Per standard lot (quote ccy)   |
| ---------- | ------------------------------ |
| EURUSD     | 100 000 × 0.0001 = **10 USD**  |
| USDJPY     | 100 000 × 0.01 = **1 000 JPY** |
| XAUUSD     | 100 × 0.01 = **1 USD**         |

`calculatePipValue(volume, spec, accountCurrency, provider, options)` then converts the quote-currency value into the **account currency** through the explicit rate interface, returning the standard ladder (standard 1.0 / mini 0.1 / micro 0.01 lots) plus the arbitrary-volume figure.

## 3. Currency conversion abstraction (§6)

Rates enter **only** through the `FxRateProvider` data interface — calculation functions never fetch live data. Resolution order is deterministic:

1. **Direct** — provider has `from→to`.
2. **Inverse** — provider has `to→from`; rate = `1/quote`, disclosed as `INVERTED_RATE`.
3. **Cross via USD** — `from→USD→to`, each hop direct **or inverse** (a USD-based rate table therefore composes every cross, e.g. `JPY→EUR = (1/USDJPY) × (1/EURUSD)`).
4. **Cross via EUR** — fallback when the USD pivot is unavailable.

Every successful conversion carries: net rate, full path (`["JPY","USD","EUR"]`), per-leg provenance (source, timestamp, kind), `estimated` flag, `stale` flag (any leg older than `maxAgeMs`, default 15 min), and warnings. Identity conversion (quote = account currency) is exact math, disclosed as `IDENTITY` — it is **not** treated as a market rate.

**Never a silent 1.** Missing path → `{ available: false, code: "NO_PATH" }`. Invalid currency → `INVALID_CURRENCY`. Non-positive/unparseable rates are dropped at table build, never coerced. Non-finite amounts → `INVALID_RATE`. A result is only ever computed from valid, positive, finite legs.

## 4. Worked examples (all unit-tested)

| Scenario                       | Math                         | Result                                              |
| ------------------------------ | ---------------------------- | --------------------------------------------------- |
| EURUSD, USD account, 1 lot     | identity                     | 10.00 USD / pip                                     |
| EURUSD, USD account, 0.37 lots | 10 × 0.37                    | 3.70 USD / pip                                      |
| EURUSD, EUR account, 1 lot     | 10 × (1/1.0850)              | **9.2166 EUR** / pip                                |
| USDJPY, JPY account            | identity                     | 1 000 JPY / pip                                     |
| USDJPY, USD account            | 1 000 × (1/150)              | **6.6667 USD** / pip                                |
| EURJPY, EUR account            | 1 000 × (1/150) × (1/1.0850) | **6.1444 EUR** / pip (cross, `COMPOSED_CROSS_RATE`) |
| GBPJPY, GBP account            | 1 000 × (1/150) × (1/1.2700) | **5.2493 GBP** / pip (cross)                        |
| XAUUSD, BRL account            | no BRL path in table         | `NO_PATH` — unavailable, geometry still disclosed   |

## 5. Limitations

- The Phase 3 application ships a **static reference rate table** (`STATIC_REFERENCE`, flagged `estimated: true`, dated) so calculators work without a live feed; every result built on it says so. Plug a live feed into the same `FxRateProvider` interface for exact values.
- `maxAgeMs` staleness is advisory (warning), not a hard failure — sizing on stale rates is possible but loudly disclosed.
- Conversion paths are capped at two legs (one pivot); exotic corridors with no USD/EUR route return `NO_PATH`.
