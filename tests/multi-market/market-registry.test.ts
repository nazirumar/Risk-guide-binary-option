/**
 * Phase 2 — Market Registry tests.
 * Pure unit tests: no DB, no Prisma. The registry is the single source of
 * truth for market identity + capabilities.
 */
import { describe, it, expect } from "vitest";
import {
  MARKET_KEYS,
  MARKET_REGISTRY,
  isMarketKey,
  getMarketDefinition,
  marketsWithCapability,
  resolveAccountMarket,
  accountAcceptsMarket,
  marketKeySchema,
} from "@/lib/markets/registry";

describe("Market Registry — identity", () => {
  it("exposes exactly the two Phase 2 markets (no crypto/stocks/futures)", () => {
    expect(MARKET_KEYS).toEqual(["BINARY_OPTIONS", "FOREX"]);
    expect(Object.keys(MARKET_REGISTRY).sort()).toEqual(["BINARY_OPTIONS", "FOREX"]);
  });

  it("every registry entry carries label + description + full capabilities", () => {
    for (const key of MARKET_KEYS) {
      const def = MARKET_REGISTRY[key];
      expect(def.key).toBe(key);
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(0);
      expect(def.capabilities.positionSizingMode).toMatch(/STAKE|LOTS/);
      expect(def.capabilities.pnlBasis).toMatch(/PAYOUT|PRICE_DELTA/);
      expect(typeof def.capabilities.supportsEquity).toBe("boolean");
      expect(typeof def.capabilities.supportsFloatingPL).toBe("boolean");
      expect(typeof def.capabilities.supportsMarginAndLeverage).toBe("boolean");
      expect(typeof def.capabilities.supportsPartialClose).toBe("boolean");
      expect(typeof def.capabilities.hasExpiry).toBe("boolean");
    }
  });

  it("binary capabilities: stake sizing, expiry, payout P/L, no margin/equity", () => {
    const caps = MARKET_REGISTRY.BINARY_OPTIONS.capabilities;
    expect(caps.positionSizingMode).toBe("STAKE");
    expect(caps.hasExpiry).toBe(true);
    expect(caps.pnlBasis).toBe("PAYOUT");
    expect(caps.supportsEquity).toBe(false);
    expect(caps.supportsFloatingPL).toBe(false);
    expect(caps.supportsMarginAndLeverage).toBe(false);
    expect(caps.supportsPartialClose).toBe(false);
  });

  it("forex capabilities: lots sizing, no expiry, price-delta P/L, equity+margin", () => {
    const caps = MARKET_REGISTRY.FOREX.capabilities;
    expect(caps.positionSizingMode).toBe("LOTS");
    expect(caps.hasExpiry).toBe(false);
    expect(caps.pnlBasis).toBe("PRICE_DELTA");
    expect(caps.supportsEquity).toBe(true);
    expect(caps.supportsFloatingPL).toBe(true);
    expect(caps.supportsMarginAndLeverage).toBe(true);
    expect(caps.supportsPartialClose).toBe(true);
  });
});

describe("Market Registry — runtime validation", () => {
  it("isMarketKey narrows valid keys", () => {
    expect(isMarketKey("FOREX")).toBe(true);
    expect(isMarketKey("BINARY_OPTIONS")).toBe(true);
  });

  it("isMarketKey rejects anything else", () => {
    expect(isMarketKey("CRYPTO")).toBe(false);
    expect(isMarketKey("STOCKS")).toBe(false);
    expect(isMarketKey("binary_options")).toBe(false); // case-sensitive
    expect(isMarketKey("")).toBe(false);
    expect(isMarketKey(null)).toBe(false);
    expect(isMarketKey(42)).toBe(false);
  });

  it("zod schema accepts valid keys and rejects unknown markets", () => {
    expect(marketKeySchema.safeParse("FOREX").success).toBe(true);
    expect(marketKeySchema.safeParse("BINARY_OPTIONS").success).toBe(true);
    expect(marketKeySchema.safeParse("CRYPTO").success).toBe(false);
    expect(marketKeySchema.safeParse(undefined).success).toBe(false);
  });

  it("getMarketDefinition returns the matching entry", () => {
    expect(getMarketDefinition("FOREX").key).toBe("FOREX");
  });
});

describe("Market Registry — capability queries", () => {
  it("marketsWithCapability finds lots-sized markets only", () => {
    expect(marketsWithCapability("positionSizingMode", "LOTS")).toEqual(["FOREX"]);
    expect(marketsWithCapability("positionSizingMode", "STAKE")).toEqual(["BINARY_OPTIONS"]);
    expect(marketsWithCapability("hasExpiry", true)).toEqual(["BINARY_OPTIONS"]);
    expect(marketsWithCapability("supportsMarginAndLeverage", true)).toEqual(["FOREX"]);
  });
});

describe("Market Registry — account market resolution", () => {
  it("null (legacy/unrestricted) resolves to BINARY_OPTIONS", () => {
    expect(resolveAccountMarket({ market: null })).toBe("BINARY_OPTIONS");
  });

  it("explicit market resolves to itself", () => {
    expect(resolveAccountMarket({ market: "FOREX" })).toBe("FOREX");
    expect(resolveAccountMarket({ market: "BINARY_OPTIONS" })).toBe("BINARY_OPTIONS");
  });

  it("legacy accounts accept binary trades and reject forex", () => {
    expect(accountAcceptsMarket({ market: null }, "BINARY_OPTIONS")).toBe(true);
    expect(accountAcceptsMarket({ market: null }, "FOREX")).toBe(false);
  });

  it("dedicated markets are strict both ways", () => {
    expect(accountAcceptsMarket({ market: "FOREX" }, "FOREX")).toBe(true);
    expect(accountAcceptsMarket({ market: "FOREX" }, "BINARY_OPTIONS")).toBe(false);
    expect(accountAcceptsMarket({ market: "BINARY_OPTIONS" }, "BINARY_OPTIONS")).toBe(true);
    expect(accountAcceptsMarket({ market: "BINARY_OPTIONS" }, "FOREX")).toBe(false);
  });
});
