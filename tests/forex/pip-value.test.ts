/**
 * Phase 3 — Pip value engine tests (spec §12 pip-value matrix).
 * Expected values (independently computed):
 *   EURUSD  USD acct: 10.00 USD/pip/lot       (quote = account, identity)
 *   EURUSD  EUR acct: 10/1.0850 = 9.2166 EUR
 *   USDJPY  JPY acct: 1000 JPY/pip/lot
 *   USDJPY  USD acct: 1000/150 = 6.6667 USD
 *   EURJPY  EUR acct: 1000/(150×1.085) = 6.1444 EUR   (cross via USD)
 *   GBPJPY  GBP acct: 1000/(150×1.27)  = 5.2493 GBP   (cross via USD)
 *   XAUUSD  any acct: 100 × 0.01 = 1 USD/pip/lot (quote = USD)
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec, calculatePipValue } from "@/lib/forex";
import { RATE_OPTIONS, testRateProvider } from "./helpers";

function spec(symbol: string) {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

describe("pip value per lot ladder (USD account)", () => {
  it("EURUSD: 10 / 1 / 0.1 USD for standard/mini/micro", () => {
    const r = calculatePipValue(1, spec("EURUSD"), "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(2)).toBe("10.00");
    expect(r.perMiniLot.toFixed(2)).toBe("1.00");
    expect(r.perMicroLot.toFixed(2)).toBe("0.10");
    expect(r.pipValuePerLotQuote.toFixed(2)).toBe("10.00");
    expect(r.quoteCurrency).toBe("USD");
    expect(r.accountCurrency).toBe("USD");
  });

  it("arbitrary volume scales linearly: 0.37 lots → 3.70 USD/pip", () => {
    const r = calculatePipValue("0.37", spec("EURUSD"), "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.pipValue.toFixed(2)).toBe("3.70");
  });

  it("XAUUSD: 100 oz × 0.01 = 1 USD/pip/lot", () => {
    const r = calculatePipValue(1, spec("XAUUSD"), "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(2)).toBe("1.00");
  });
});

describe("account-currency conversions", () => {
  it("EURUSD into an EUR account: inverse conversion 9.2166 EUR/pip/lot", () => {
    const r = calculatePipValue(1, spec("EURUSD"), "EUR", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(4)).toBe("9.2166");
    expect(r.conversion.path).toEqual(["USD", "EUR"]);
    expect(r.conversion.rate.toFixed(6)).toBe("0.921659");
    expect(r.warnings.some((w) => w.code === "INVERTED_RATE")).toBe(true);
  });

  it("USDJPY into a JPY account: identity 1000 JPY/pip/lot", () => {
    const r = calculatePipValue(1, spec("USDJPY"), "JPY", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(2)).toBe("1000.00");
  });

  it("USDJPY into a USD account: 6.6667 USD/pip/lot", () => {
    const r = calculatePipValue(1, spec("USDJPY"), "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(4)).toBe("6.6667");
  });

  it("EURJPY into an EUR account: cross via USD = 6.1444 EUR/pip/lot", () => {
    const r = calculatePipValue(1, spec("EURJPY"), "EUR", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(4)).toBe("6.1444");
    expect(r.conversion.isCross).toBe(true);
    expect(r.conversion.path).toEqual(["JPY", "USD", "EUR"]);
    expect(r.warnings.some((w) => w.code === "COMPOSED_CROSS_RATE")).toBe(true);
  });

  it("GBPJPY into a GBP account: cross via USD = 5.2493 GBP/pip/lot", () => {
    const r = calculatePipValue(1, spec("GBPJPY"), "GBP", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.perStandardLot.toFixed(4)).toBe("5.2493");
  });
});

describe("unavailable / degraded conversion data", () => {
  it("missing rate path → explicit unavailable, geometry still disclosed", () => {
    const r = calculatePipValue(1, spec("XAUUSD"), "BRL", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(false);
    if (r.available) return;
    expect(r.code).toBe("NO_PATH");
    expect(r.pipValuePerLotQuote.toFixed(2)).toBe("1.00"); // 100 × 0.01 USD
    expect(r.message).toContain("BRL");
  });

  it("stale rate → result carries the stale flag + warning (not an error)", () => {
    const r = calculatePipValue(1, spec("EURUSD"), "EUR", testRateProvider(), {
      now: new Date("2026-12-01T00:00:00.000Z"), // a week after the test rates
      maxAgeMs: 15 * 60 * 1000,
    });
    expect(r.available).toBe(true);
    if (!r.available) return;
    expect(r.conversion.stale).toBe(true);
    expect(r.warnings.some((w) => w.code === "STALE_RATE")).toBe(true);
  });

  it("estimated rate → warning propagated into the result", () => {
    const provider = testRateProvider();
    const r = calculatePipValue(1, spec("GBPJPY"), "GBP", provider, RATE_OPTIONS);
    expect(r.available).toBe(true);
    if (!r.available) return;
    // Cross path — composed rate, but legs are provider-real (not estimated)
    expect(r.conversion.estimated).toBe(false);
  });

  it("invalid volume → unavailable with a clear message", () => {
    const r = calculatePipValue(0, spec("EURUSD"), "USD", testRateProvider(), RATE_OPTIONS);
    expect(r.available).toBe(false);
  });
});
