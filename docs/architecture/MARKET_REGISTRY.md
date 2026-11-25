# Market Registry

**Code:** `src/lib/markets/registry.ts` · **Tests:** `tests/multi-market/market-registry.test.ts` · **Status:** implemented in Phase 2

## Purpose

The registry is the single source of truth for (a) which markets exist, (b) what each market can do. Before Phase 2 the only "market" concept was the binary-options journal; Phase 2 introduces market identity without scattering `if (market === "FOREX")` comparisons through the codebase.

## API

```ts
export const MARKET_KEYS = ["BINARY_OPTIONS", "FOREX"] as const;
export type MarketKey = (typeof MARKET_KEYS)[number];
export const marketKeySchema: z.ZodEnum<["BINARY_OPTIONS", "FOREX"]>;

export interface MarketCapabilities {
  supportsEquity: boolean; // live equity incl. floating P/L
  supportsFloatingPL: boolean; // unrealized P/L exists
  supportsMarginAndLeverage: boolean;
  supportsPartialClose: boolean;
  positionSizingMode: "STAKE" | "LOTS";
  hasExpiry: boolean;
  pnlBasis: "PAYOUT" | "PRICE_DELTA";
  analyticsFamily: "PAYOUT_STATS" | "PRICE_PNL_STATS";
}

export const MARKET_REGISTRY: Readonly<Record<MarketKey, MarketDefinition>>;
export function isMarketKey(value: unknown): value is MarketKey;
export function getMarketDefinition(key: MarketKey): MarketDefinition;
export function marketsWithCapability<K>(
  capability: K,
  expected: MarketCapabilities[K],
): MarketKey[];
export function resolveAccountMarket(account: { market: MarketKey | null }): MarketKey;
export function accountAcceptsMarket(
  account: { market: MarketKey | null },
  proposal: MarketKey,
): boolean;
```

## Capability matrix (Phase 2 facts)

| Capability            | BINARY_OPTIONS                | FOREX                                              |
| --------------------- | ----------------------------- | -------------------------------------------------- |
| Position sizing       | `STAKE`                       | `LOTS`                                             |
| P/L basis             | `PAYOUT` (win = stake×payout) | `PRICE_DELTA` (engine: Phase 3)                    |
| Expiry                | yes (`expiryMinutes`)         | no                                                 |
| Equity / floating P/L | no                            | yes                                                |
| Margin + leverage     | no                            | yes                                                |
| Partial close         | no                            | yes (market capability; the _feature_ is Phase 3+) |
| Analytics family      | payout stats                  | price/P&L stats                                    |

## Account-market semantics (strict, deliberate)

- `TradingAccount.market` is **nullable**. `null` = legacy/unrestricted account; `resolveAccountMarket` returns `BINARY_OPTIONS` for it — every pre-Phase-2 account behaves exactly as before.
- `accountAcceptsMarket` requires an **exact match**: legacy and BINARY_OPTIONS-pinned accounts accept binary trades only; a FOREX-pinned account accepts forex trades only. Mixing markets on one account is a conscious Phase 3+ product decision, not an accident.
- Enforcement point for trading: `createForexTradeAction` (registry check) and `evaluateTradeRisk` (contract rule `MARKET_NOT_ALLOWED`).

## Extensibility

Adding a market in a later phase = one entry in `MARKET_REGISTRY` + one key in `MARKET_KEYS` (+ schema enum migration). The compile-time exhaustiveness guard (`_exhaustive`) and the runtime tests force every new entry to declare full capabilities. **Not** added in Phase 2 by design: cryptocurrency, stocks, futures.

## Framework-freeness

The module imports only `zod`. `MarketKey` is structurally identical to the Prisma `Market` enum, so Prisma values flow in and out without conversion, but the registry stays unit-testable without a database — the same discipline as `src/lib/calc`.
