# Currency Impact Mapping

**Phase 8 — spec §6/§15**

## Principle

The mapping identifies **potential relevance** — never direction, never magnitude,
never "every event affects every instrument equally". Unsupported instruments are
reported as `known: false` with an explicit "relevance could not be determined"
rationale; nothing is guessed.

## Implementation (`src/lib/calendar/impact-mapping.ts`)

`relevanceForInstrument(symbol, overrides?)` → `{ symbol, currencies, known, rationale }`

| Input                  | Result              | Rationale                                                        |
| ---------------------- | ------------------- | ---------------------------------------------------------------- |
| `EURUSD`               | `[EUR, USD]`, known | Base + quote currency of the pair                                |
| `GBPUSD`               | `[GBP, USD]`, known | Same rule                                                        |
| `USDJPY`               | `[USD, JPY]`, known | Same rule                                                        |
| `AUDUSD`               | `[AUD, USD]`, known | Same rule                                                        |
| `XAUUSD` / `GOLD*`     | `[USD]`, known      | USD-driven approximation, **disclosed as such** in the rationale |
| `XAGUSD` / `SILVER*`   | `[USD]`, known      | Same approximation                                               |
| `BTCUSD`               | unknown, `[]`       | Not a recognized forex pair — no invented relevance              |
| 6-letter non-FX ticker | unknown, `[]`       | No half-guessing: base "XAU"-style unknown halves are rejected   |
| User override          | `[...]`, known      | User-defined mapping takes precedence (configurable, §6)         |

Broker spelling decorations are normalized first (`eurusd` ≡ `EURUSD`), consistent
with the MT5 ingest normalizer's decoration strip.

`filterEventsByCurrencies(events, currencies)` does the event-side filtering
(case-insensitive; empty currency set → no relevance, never "everything").

## Where it is used

- **News engine** (§7): the mapped currency set defines which events are relevant.
- **Planner** (§9): the workspace news panel shows the mapped currencies and the
  rationale verbatim — including the metals approximation disclosure.
- **Notification sweep** (§11): currency filters are user-configured on top of the
  mapping.

## Extending

Add a code-owned rule in `relevanceForInstrument` (e.g. index CFDs) OR supply a
user override map (planner/settings pass-through). Both are explicit and visible
in the rationale — no hidden heuristics.
