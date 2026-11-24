/**
 * Phase 3 — FX rate conversion engine tests (spec §6).
 * Expected rates computed independently: 1/1.0850, 1/150, 1/(150×1.085)…
 */
import { describe, it, expect } from "vitest";
import { Decimal } from "decimal.js";
import { convertCurrency, createStaticRateProvider, type StaticRateInput } from "@/lib/forex";
import { RATE_OPTIONS, TEST_NOW, TEST_RATES, testRateProvider } from "./helpers";

describe("conversion paths", () => {
  it("direct: EUR→USD at 1.0850", () => {
    const r = convertCurrency(100, "EUR", "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.amount.toFixed(2)).toBe("108.50");
    expect(r.rate.toFixed(4)).toBe("1.0850");
    expect(r.path).toEqual(["EUR", "USD"]);
    expect(r.isCross).toBe(false);
    expect(r.estimated).toBe(false);
    expect(r.stale).toBe(false);
  });

  it("inverse: USD→EUR = 1/1.0850, flagged INVERTED_RATE", () => {
    const r = convertCurrency(1085, "USD", "EUR", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.amount.toFixed(2)).toBe("1000.00"); // 1085 / 1.085 = 1000 exactly
    expect(r.legs[0]?.kind).toBe("INVERSE");
    expect(r.warnings.some((w) => w.code === "INVERTED_RATE")).toBe(true);
  });

  it("inverse: JPY→USD = 1/150 → 1000 JPY = 6.6667 USD", () => {
    const r = convertCurrency(1000, "JPY", "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.amount.toFixed(4)).toBe("6.6667");
  });

  it("cross via USD: EUR→JPY = 1.0850 × 150 → 10 EUR = 1500 JPY", () => {
    const r = convertCurrency(10, "EUR", "JPY", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.amount.toFixed(2)).toBe("1627.50"); // 10 × 1.0850 × 150
    expect(r.path).toEqual(["EUR", "USD", "JPY"]);
    expect(r.isCross).toBe(true);
    expect(r.warnings.some((w) => w.code === "COMPOSED_CROSS_RATE")).toBe(true);
  });

  it("cross via USD: JPY→EUR through the pivot", () => {
    const r = convertCurrency(25000, "JPY", "EUR", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.amount.toFixed(4)).toBe("153.6098"); // 25000 / (150 × 1.0850)
    expect(r.isCross).toBe(true);
  });

  it("cross via EUR fallback when the USD pivot is missing", () => {
    const provider = createStaticRateProvider([
      { from: "EUR", to: "GBP", rate: "0.8500" },
      { from: "JPY", to: "EUR", rate: "0.00615" },
    ]);
    const r = convertCurrency(1000, "JPY", "GBP", provider, RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.path).toEqual(["JPY", "EUR", "GBP"]);
    expect(r.amount.toFixed(2)).toBe("5.23"); // 1000 × 0.00615 × 0.85 = 5.2275
  });

  it("identity conversion is exact and disclosed (no fake rate)", () => {
    const r = convertCurrency(42, "USD", "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.amount.toFixed(2)).toBe("42.00");
    expect(r.sources).toEqual(["IDENTITY"]);
    expect(r.stale).toBe(false);
    expect(r.estimated).toBe(false);
  });
});

describe("unavailable conversions — never a silent 1", () => {
  it("no path to an unsupported currency → explicit NO_PATH", () => {
    const r = convertCurrency(1, "USD", "BRL", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(false);
    if (r.available) return;
    expect(r.code).toBe("NO_PATH");
  });

  it("invalid currency codes are rejected", () => {
    const r = convertCurrency(1, "US", "USD!", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(false);
    if (r.available) return;
    expect(r.code).toBe("INVALID_CURRENCY");
  });

  it("invalid (non-positive) quotes are dropped at table build — result is NO_PATH, never a guess", () => {
    const provider = createStaticRateProvider([{ from: "USD", to: "BRL", rate: "0" }]);
    expect(provider.getQuote("USD", "BRL")).toBeNull();
    const r = convertCurrency(1, "USD", "BRL", provider, RATE_OPTIONS);
    expect(r.available).toBe(false);
    if (r.available) return;
    expect(r.code).toBe("NO_PATH");
  });

  it("non-finite amounts are rejected", () => {
    const r = convertCurrency("abc", "USD", "EUR", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(false);
  });
});

describe("staleness + estimation disclosure", () => {
  it("rates older than maxAgeMs are flagged stale with a warning", () => {
    const provider = createStaticRateProvider([
      { from: "EUR", to: "USD", rate: "1.0850", asOf: "2026-11-01T00:00:00.000Z" },
    ]);
    const r = convertCurrency(1, "EUR", "USD", provider, {
      now: TEST_NOW,
      maxAgeMs: 15 * 60 * 1000,
    });
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.stale).toBe(true);
    expect(r.warnings.some((w) => w.code === "STALE_RATE")).toBe(true);
  });

  it("fresh rates are not stale", () => {
    const provider = createStaticRateProvider([
      { from: "EUR", to: "USD", rate: "1.0850", asOf: "2026-11-24T11:55:00.000Z" },
    ]);
    const r = convertCurrency(1, "EUR", "USD", provider, {
      now: TEST_NOW,
      maxAgeMs: 15 * 60 * 1000,
    });
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.stale).toBe(false);
  });

  it("estimated flags propagate from the provider (and through cross legs)", () => {
    const provider = createStaticRateProvider([
      { from: "EUR", to: "USD", rate: "1.0850", estimated: true, asOf: "2026-11-24T11:58:00.000Z" },
      {
        from: "USD",
        to: "JPY",
        rate: "150.000",
        estimated: false,
        asOf: "2026-11-24T11:58:00.000Z",
      },
    ] as StaticRateInput[]);
    const direct = convertCurrency(1, "EUR", "USD", provider, RATE_OPTIONS);
    expect(direct.available && direct.estimated).toBe(true);
    expect(direct.available && direct.warnings.some((w) => w.code === "ESTIMATED_RATE")).toBe(true);

    // JPY→EUR = (1/USDJPY) × (1/EURUSD): one estimated leg propagates.
    const cross = convertCurrency(1, "JPY", "EUR", provider, RATE_OPTIONS);
    expect(cross.available).toBe(true);
    expect(cross.available && cross.estimated).toBe(true);
    expect(cross.available && cross.warnings.some((w) => w.code === "ESTIMATED_RATE")).toBe(true);
  });

  it("stale propagates through BOTH legs of a cross", () => {
    const provider = createStaticRateProvider([
      { from: "EUR", to: "USD", rate: "1.0850", asOf: "2026-11-01T00:00:00.000Z" },
      { from: "USD", to: "JPY", rate: "150.000", asOf: "2026-11-24T11:58:00.000Z" },
    ]);
    const r = convertCurrency(1, "EUR", "JPY", provider, {
      now: TEST_NOW,
      maxAgeMs: 15 * 60 * 1000,
    });
    expect(r.available && r.stale).toBe(true);
  });
});

describe("static provider construction", () => {
  it("ignores invalid rows instead of failing the whole table", () => {
    const provider = createStaticRateProvider([
      { from: "EUR", to: "USD", rate: "1.0850" },
      { from: "USD", to: "BRL", rate: "-1" }, // invalid → dropped
      { from: "USD", to: "ZAR", rate: "abc" }, // invalid → dropped
    ]);
    expect(provider.getQuote("EUR", "USD")).not.toBeNull();
    expect(provider.getQuote("USD", "BRL")).toBeNull();
    expect(provider.getQuote("USD", "ZAR")).toBeNull();
  });

  it("is case-insensitive on currency codes", () => {
    const provider = createStaticRateProvider([{ from: "eur", to: "usd", rate: "1.0850" }]);
    expect(provider.getQuote("EUR", "USD")).not.toBeNull();
  });

  it("Decimal rate arithmetic stays exact across composition", () => {
    const r = convertCurrency(3, "EUR", "JPY", testRateProvider(), RATE_OPTIONS);
    expect(r.available && r.amount.equals(new Decimal("488.250"))).toBe(true);
  });
});
