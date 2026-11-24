# Forex Instrument Specification System

**Phase 3 — RiskGuard multi-market platform · Module: calculation engine**
Companion code: `src/lib/forex/instrument-spec.ts`

---

## 1. Purpose

The specification system is the single source of truth for everything the calculation engines know about an instrument: pip/tick geometry, contract size, broker volume constraints, margin-rate hints, trading status and — critically — **where every number came from**. No calculator hardcodes "EURUSD means 0.0001": every value is read from a resolved `ForexInstrumentSpec`.

## 2. The `ForexInstrumentSpec` interface

| Field                                    | Meaning                                                                                 | Typical values                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------ |
| `symbol`                                 | Trading symbol, broker spelling preserved                                               | `EURUSD`, `XAUUSD`, `EURUSD.m`             |
| `displayName`                            | Human label                                                                             | "Euro / US Dollar"                         |
| `base` / `quote`                         | ISO currencies; quote = profit currency                                                 | `EUR`/`USD`; gold uses `XAU`/`USD`         |
| `assetClass`                             | `MAJOR` · `MINOR` · `EXOTIC` · `METAL` · `ENERGY` · `INDEX_CFD` · `CRYPTO_CFD`          |                                            |
| `pipSize`                                | One pip in price terms                                                                  | 0.0001 majors · 0.01 JPY pairs · 0.01 gold |
| `pipetteSize`                            | One point (default `pipSize ÷ 10`)                                                      | 0.00001 / 0.001                            |
| `tickSize`                               | Minimum quoted increment                                                                | 5-digit majors: 0.00001                    |
| `pricePrecision`                         | Quote digits                                                                            | 5 / 3 / 2                                  |
| `contractSize`                           | Base units per 1.0 standard lot                                                         | 100 000 FX · 100 oz XAU                    |
| `volumeMin` / `volumeMax` / `volumeStep` | Broker volume grid (lots)                                                               | 0.01 / 100 / 0.01                          |
| `marginRatePct`                          | Fraction-of-notional margin rate                                                        | 0.0033 ≈ 1:300; `null` = unknown           |
| `maxLeverage`                            | Informational broker cap                                                                | 500                                        |
| `commissionPerLot`                       | Per lot per side, account currency                                                      | 3.5; `null` = unknown                      |
| `swapLong` / `swapShort`                 | Overnight rate per lot                                                                  | signed; `null` = unknown                   |
| `tradingStatus`                          | `ACTIVE` · `CLOSE_ONLY` · `SUSPENDED` · `DISABLED`                                      |                                            |
| `source`                                 | `BUILTIN_DEFAULT` · `DB_INSTRUMENT` · `BROKER_OVERRIDE` · `MT5_BRIDGE` · `MANUAL_ENTRY` |                                            |
| `brokerName`                             | Broker context, `null` = generic                                                        |                                            |
| `updatedAt`                              | ISO timestamp of last refresh                                                           |                                            |

## 3. Resolution pipeline

`resolveInstrumentSpec(input)` merges (highest precedence last):

1. **Built-in defaults** (`DEFAULT_FOREX_INSTRUMENTS`) — the eight Phase 3 instruments: EURUSD, GBPUSD, USDJPY, EURJPY, GBPJPY, AUDUSD, USDCAD, XAUUSD.
2. **Provided overrides** — DB `Instrument` rows, broker payloads or future MT5 bridge data. Absent (`undefined`) fields never clobber defaults; string inputs (`"100000"`) are normalized through Zod.

Rules enforced during resolution:

- **No invented precision.** A symbol with no built-in default and an incomplete spec (missing `pipSize`, `contractSize`, `volumeMin/Max/Step`) is rejected with `INVALID_SPEC` — the engine refuses to guess.
- **Pip must sit on the tick grid** (`pipSize ≥ tickSize`, whole multiple preferred; fractional multiples warn).
- **Volume grid sanity** — `volumeMax ≥ volumeMin`; a `volumeMin` that is not a step multiple warns (normalization uses `min + k×step`).
- **Base ≠ quote.**
- Warnings surface unknown margin rate, unknown commission, unknown swap and non-`ACTIVE` status — calculators disclose them in every result.

## 4. Broker context

Specifications differ per broker — XAUUSD is the canonical example (100 oz vs 10 oz contracts, 2- vs 3-digit quotes, different volume caps). `selectSpecForBroker(candidates, symbol, brokerName)` picks the broker-specific spec when `brokerName` matches and falls back to the generic entry otherwise. The server service (`src/server/lib/forex-calculators.ts`) stamps DB-backed overrides with `source: "DB_INSTRUMENT"` and the account's broker name, so provenance is always visible in calculator output.

## 5. MT5 readiness

The field set deliberately mirrors what an MT5 `SYMBOL_*` property dump provides (`SYMBOL_TRADE_CONTRACT_SIZE`, `SYMBOL_VOLUME_MIN/MAX/STEP`, `SYMBOL_DIGITS`, `SYMBOL_TRADE_TICK_SIZE`…). A future MT5 integration populates `ForexInstrumentSpecInput` (strings accepted, Zod normalizes) with `source: "MT5_BRIDGE"` — no engine change required.

## 6. Example

```ts
const r = resolveInstrumentSpec({
  ...findDefaultSpec("XAUUSD")!,
  contractSize: 10, // this broker's gold contract
  volumeMax: 50,
  source: "BROKER_OVERRIDE",
  brokerName: "BrokerB",
});
// r.ok === true
// r.spec.contractSize === 10   ← override applied
// r.spec.pipSize === 0.01      ← default preserved
```

## 7. Limitations

- Built-in defaults are industry-typical retail values (MT5-style), valid **as defaults only** — real broker data must override them before production sizing decisions.
- No session/holiday calendar (trading status is a static flag).
- Fractional-pip instruments warn but are allowed (the pip still drives all math).
