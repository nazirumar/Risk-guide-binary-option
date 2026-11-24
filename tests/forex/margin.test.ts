/**
 * Phase 3 — Margin estimator tests (spec §12 margin matrix).
 * Hand-computed: EURUSD 1 lot @1.08500 → notional 108 500 USD;
 * 1:100 → 1 085 USD; USDJPY @150 → 15 000 000 JPY, 1:100 → 150 000 JPY;
 * spec rate 0.02 → 2 170 USD (≈1:50); 1 085 USD → 1 000 EUR exactly.
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec, estimateMargin } from "@/lib/forex";
import { RATE_OPTIONS, testRateProvider } from "./helpers";

function spec(symbol = "EURUSD", overrides: Record<string, unknown> = {}) {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)!, ...overrides });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

const baseInput = {
  symbol: "EURUSD",
  direction: "LONG" as const,
  volume: 1,
  price: "1.08500",
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
};

describe("known leverage", () => {
  it("EURUSD 1 lot @ 1.08500, 1:100 → notional 108 500 USD, margin 1 085 USD", () => {
    const r = estimateMargin({ ...baseInput, leverage: 100, spec: spec() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.baseUnits.toFixed(0)).toBe("100000");
    expect(r.notionalQuote.toFixed(2)).toBe("108500.00");
    expect(r.marginQuote.toFixed(2)).toBe("1085.00");
    expect(r.marginCurrency).toBe("USD");
    expect(r.leverageUsed.toFixed(0)).toBe("100");
    expect(r.leverageSource).toBe("EXPLICIT_INPUT");
    expect(r.accountMargin?.amount.toFixed(2)).toBe("1085.00");
    expect(r.accountMargin?.currency).toBe("USD");
    expect(r.isApproximate).toBe(true);
    expect(r.assumptions.length).toBeGreaterThan(0);
    expect(r.warnings.some((w) => w.code === "APPROXIMATE_MARGIN")).toBe(true);
  });

  it("fractional volumes scale linearly: 0.5 lots → 542.50 USD", () => {
    const r = estimateMargin({ ...baseInput, volume: "0.5", leverage: 100, spec: spec() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.marginQuote.toFixed(2)).toBe("542.50");
  });

  it("SHORT direction computes the same flat exposure (direction-independent)", () => {
    const r = estimateMargin({ ...baseInput, direction: "SHORT", leverage: 100, spec: spec() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.marginQuote.toFixed(2)).toBe("1085.00");
  });
});

describe("different account currencies", () => {
  it("USDJPY into a JPY account: 15 000 000 notional, 150 000 JPY margin (identity)", () => {
    const r = estimateMargin({
      symbol: "USDJPY",
      direction: "SHORT",
      volume: 1,
      price: "150.000",
      leverage: 100,
      spec: spec("USDJPY"),
      accountCurrency: "JPY",
      rateProvider: testRateProvider(),
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notionalQuote.toFixed(0)).toBe("15000000");
    expect(r.marginQuote.toFixed(2)).toBe("150000.00");
    expect(r.accountMargin?.amount.toFixed(2)).toBe("150000.00");
  });

  it("EURUSD into an EUR account: 1 085 USD → 1 000.00 EUR exactly (inverse rate)", () => {
    const r = estimateMargin({ ...baseInput, leverage: 100, spec: spec(), accountCurrency: "EUR" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.accountMargin?.amount.toFixed(2)).toBe("1000.00");
    expect(r.accountMargin?.conversionRate.toFixed(6)).toBe("0.921659");
    expect(r.assumptions.some((a) => a.includes("USD→EUR"))).toBe(true);
  });
});

describe("spec margin rate fallback", () => {
  it("no explicit leverage but spec marginRatePct = 0.02 → 2 170 USD (≈1:50)", () => {
    const s = spec("EURUSD", { marginRatePct: 0.02, maxLeverage: null });
    const r = estimateMargin({ ...baseInput, leverage: null, spec: s });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.marginQuote.toFixed(2)).toBe("2170.00");
    expect(r.leverageUsed.toFixed(0)).toBe("50");
    expect(r.leverageSource).toBe("SPEC_MARGIN_RATE");
    expect(r.warnings.some((w) => w.code === "SPEC_MARGIN_RATE_USED")).toBe(true);
  });
});

describe("unavailable / unsupported margin rules", () => {
  it("no leverage AND no spec rate → MARGIN_RATE_UNKNOWN, no estimate", () => {
    const s = spec("EURUSD", { marginRatePct: null, maxLeverage: null });
    const r = estimateMargin({ ...baseInput, leverage: null, spec: s });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "MARGIN_RATE_UNKNOWN")).toBe(true);
  });

  it("invalid leverage (≤ 1) → INVALID_LEVERAGE", () => {
    const r = estimateMargin({ ...baseInput, leverage: 1, spec: spec() });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "INVALID_LEVERAGE")).toBe(true);
  });

  it("conversion unavailable → quote margin still returned, account margin explicitly unavailable", () => {
    const r = estimateMargin({ ...baseInput, leverage: 100, spec: spec(), accountCurrency: "BRL" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.accountMargin).toBeNull();
    expect(r.accountMarginUnavailable?.code).toBe("CONVERSION_FAILED");
    expect(r.assumptions.some((a) => a.includes("NOT computed"))).toBe(true);
  });

  it("tiered broker margin → UNSUPPORTED_TIERED_MARGIN (refuses to fake it)", () => {
    const r = estimateMargin({
      ...baseInput,
      leverage: 100,
      spec: spec(),
      brokerRules: { tieredMargin: true },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "UNSUPPORTED_TIERED_MARGIN")).toBe(true);
  });

  it("SEPARATE hedged margin → warning that hedging is unmodeled", () => {
    const r = estimateMargin({
      ...baseInput,
      leverage: 100,
      spec: spec(),
      brokerRules: { hedgedMargin: "SEPARATE" },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings.some((w) => w.code === "HEDGED_MARGIN_UNMODELED")).toBe(true);
  });

  it("broker-divergent instrument: XAUUSD with a 10-oz override → notional 10 × price", () => {
    const s = spec("XAUUSD", { contractSize: 10, marginRatePct: null, maxLeverage: null });
    const r = estimateMargin({
      symbol: "XAUUSD",
      direction: "LONG",
      volume: 2,
      price: "1934.55",
      leverage: 100,
      spec: s,
      accountCurrency: "USD",
      rateProvider: testRateProvider(),
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.baseUnits.toFixed(0)).toBe("20"); // 2 lots × 10 oz
    expect(r.notionalQuote.toFixed(2)).toBe("38691.00"); // 20 × 1934.55
    expect(r.marginQuote.toFixed(2)).toBe("386.91"); // / 100
  });
});
