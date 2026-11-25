/**
 * Phase 2 — Market Registry: the single source of truth for which markets
 * exist and what each market can do.
 *
 * Rules this module enforces (docs/architecture/MARKET_REGISTRY.md):
 *   - Market identity is centralized here. Feature code branches on
 *     capabilities from the registry, never on scattered string comparisons.
 *   - Runtime validation goes through `marketKeySchema` (Zod, the project's
 *     existing validation framework).
 *   - Adding a market = adding one entry below + its capabilities. No other
 *     registry edits. Cryptocurrency / stocks / futures are explicitly out of
 *     scope for this phase (see PROJECT_RULES.md + Phase 2 spec).
 *
 * The `MarketKey` union is structurally identical to the Prisma `Market` enum
 * (schema.prisma), but this module deliberately does NOT import `@prisma/client`
 * — it stays framework-free and unit-testable in isolation, like everything
 * else in `src/lib/`.
 */
import { z } from "zod";

/** Every market the platform recognizes, Phase 2 scope. */
export const MARKET_KEYS = ["BINARY_OPTIONS", "FOREX"] as const;

export type MarketKey = (typeof MARKET_KEYS)[number];

/** Zod validation — reuse everywhere forms/actions accept a market field. */
export const marketKeySchema = z.enum(["BINARY_OPTIONS", "FOREX"]);

/** What a market can and cannot do. Capability flags drive branching; they
 *  replace per-feature hardcoding ("if market === 'FOREX'" is a smell). */
export interface MarketCapabilities {
  /** Account carries a live equity figure (floating P/L included). */
  supportsEquity: boolean;
  /** Open positions have unrealized P/L. */
  supportsFloatingPL: boolean;
  /** Positions consume margin; leverage applies. */
  supportsMarginAndLeverage: boolean;
  /** A position can be closed partially, keeping remainder open. */
  supportsPartialClose: boolean;
  /** How exposure is sized: binary stakes vs forex lots. */
  positionSizingMode: "STAKE" | "LOTS";
  /** Trades have a time-to-live (binary expiry). Forex positions do not. */
  hasExpiry: boolean;
  /** How realized P/L is produced: payout multiple vs price delta. */
  pnlBasis: "PAYOUT" | "PRICE_DELTA";
  /** Analytics metric family the market reports (see analytics contract). */
  analyticsFamily: "PAYOUT_STATS" | "PRICE_PNL_STATS";
}

export interface MarketDefinition {
  key: MarketKey;
  /** Stable machine label (logs, analytics, UI copy). */
  label: string;
  /** Human-readable description. */
  description: string;
  capabilities: MarketCapabilities;
}

// ─── Registry entries ────────────────────────────────────────────────────────

const BINARY_OPTIONS: MarketDefinition = {
  key: "BINARY_OPTIONS",
  label: "Binary Options",
  description:
    "Fixed-payout contracts: stake in, WIN pays stake×payout, LOSS takes the stake, TIE refunds. Time-boxed by expiryMinutes.",
  capabilities: {
    supportsEquity: false,
    supportsFloatingPL: false,
    supportsMarginAndLeverage: false,
    supportsPartialClose: false,
    positionSizingMode: "STAKE",
    hasExpiry: true,
    pnlBasis: "PAYOUT",
    analyticsFamily: "PAYOUT_STATS",
  },
};

const FOREX: MarketDefinition = {
  key: "FOREX",
  label: "Forex",
  description:
    "Currency pairs traded in lots with entry/exit prices, stop loss / take profit, commission and swap. Margin + leverage apply; positions float until closed.",
  capabilities: {
    supportsEquity: true,
    supportsFloatingPL: true,
    supportsMarginAndLeverage: true,
    // Phase 3+ scope decision (Phase 1 architecture blueprint §4): child-trade
    // linkage for partial closes. The data model leaves room; the feature is
    // not built yet — the flag states the market's capability, not the app's.
    supportsPartialClose: true,
    positionSizingMode: "LOTS",
    hasExpiry: false,
    pnlBasis: "PRICE_DELTA",
    analyticsFamily: "PRICE_PNL_STATS",
  },
};

/** The registry. Iterating MARKET_KEYS keeps entries exhaustive. */
export const MARKET_REGISTRY: Readonly<Record<MarketKey, MarketDefinition>> = {
  BINARY_OPTIONS: BINARY_OPTIONS,
  FOREX: FOREX,
};

/** Compile-time exhaustiveness guard: every key must have a definition. */
const _exhaustive: Record<MarketKey, MarketDefinition> = {
  BINARY_OPTIONS: MARKET_REGISTRY.BINARY_OPTIONS,
  FOREX: MARKET_REGISTRY.FOREX,
};
void _exhaustive;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Narrow an unknown value to a MarketKey (runtime check, no throw). */
export function isMarketKey(value: unknown): value is MarketKey {
  return typeof value === "string" && (MARKET_KEYS as readonly string[]).includes(value);
}

/** Get a definition — throws on unknown keys so bad data fails loudly. */
export function getMarketDefinition(key: MarketKey): MarketDefinition {
  return MARKET_REGISTRY[key];
}

/** Markets that expose a given capability — used by feature code instead of
 *  per-market conditionals. */
export function marketsWithCapability<K extends keyof MarketCapabilities>(
  capability: K,
  expected: MarketCapabilities[K],
): MarketKey[] {
  return MARKET_KEYS.filter((key) => MARKET_REGISTRY[key].capabilities[capability] === expected);
}

/**
 * Resolve the effective market of a trading account.
 *
 * `TradingAccount.market` is nullable by design (Phase 2 migration is
 * additive): null means "legacy / unrestricted account" — every account that
 * existed before Phase 2 is a binary journal account, so the resolved market
 * is BINARY_OPTIONS. New accounts can pin FOREX or BINARY_OPTIONS explicitly.
 */
export function resolveAccountMarket(account: { market: MarketKey | null }): MarketKey {
  return account.market ?? "BINARY_OPTIONS";
}

/**
 * Whether an account accepts a trade proposal for the given market.
 *
 * Account market semantics are strict: null (legacy) resolves to
 * BINARY_OPTIONS, so pre-Phase-2 accounts behave exactly as before — they
 * journal binary trades only. A FOREX-pinned account accepts forex trades
 * only, and a BINARY_OPTIONS-pinned account accepts binary trades only.
 * Mixing markets on one account is a Phase 3+ product decision, not an
 * accident this function permits.
 */
export function accountAcceptsMarket(
  account: { market: MarketKey | null },
  proposal: MarketKey,
): boolean {
  return resolveAccountMarket(account) === proposal;
}
