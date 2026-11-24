/**
 * Phase 3 — Forex P&L calculator tests (spec §12 P&L matrix).
 * Hand-computed: EURUSD 1 lot / 10 pips = 100 USD gross;
 * net = gross − commission − otherFees + swap (swap SIGNED: −2 cost).
 * EURJPY 0.5 lots, 50 pips → 25 000 JPY gross → 24 300 JPY net (700 comm);
 * 25 000 JPY → 153.6098 EUR via the USD pivot.
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec, calculateForexPnl } from "@/lib/forex";
import { RATE_OPTIONS, testRateProvider } from "./helpers";

function spec(symbol = "EURUSD") {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

const baseInput = {
  direction: "LONG" as const,
  entryPrice: "1.08500",
  exitPrice: "1.08600", // +10 pips
  volume: 1,
  pnlType: "REALIZED" as const,
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
};

describe("directional P&L (USD account, EURUSD)", () => {
  it("winning BUY: +10 pips → gross 100, net 93 with 7 commission", () => {
    const r = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 7,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pipMovement.toFixed(1)).toBe("10.0");
    expect(r.priceMovement.toFixed(6)).toBe("0.001000");
    expect(r.grossQuote.toFixed(2)).toBe("100.00");
    expect(r.grossAccount?.toFixed(2)).toBe("100.00");
    expect(r.netAccount?.toFixed(2)).toBe("93.00");
    expect(r.pnlType).toBe("REALIZED");
    expect(r.quoteCurrency).toBe("USD");
    expect(r.accountCurrency).toBe("USD");
  });

  it("losing BUY: −20 pips → gross −200, net −207 with commission", () => {
    const r = calculateForexPnl({
      ...baseInput,
      exitPrice: "1.08300",
      spec: spec(),
      commission: 7,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pipMovement.toFixed(1)).toBe("-20.0");
    expect(r.grossQuote.toFixed(2)).toBe("-200.00");
    expect(r.netAccount?.toFixed(2)).toBe("-207.00");
  });

  it("winning SELL: entry 1.08500 → exit 1.08300 = +20 pips, net 193", () => {
    const r = calculateForexPnl({
      ...baseInput,
      direction: "SHORT",
      exitPrice: "1.08300",
      spec: spec(),
      commission: 7,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pipMovement.toFixed(1)).toBe("20.0");
    expect(r.grossQuote.toFixed(2)).toBe("200.00");
    expect(r.netAccount?.toFixed(2)).toBe("193.00");
  });

  it("losing SELL: exit above entry = −20 pips, net −207", () => {
    const r = calculateForexPnl({
      ...baseInput,
      direction: "SHORT",
      exitPrice: "1.08700",
      spec: spec(),
      commission: 7,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pipMovement.toFixed(1)).toBe("-20.0");
    expect(r.netAccount?.toFixed(2)).toBe("-207.00");
  });
});

describe("fees and swap (signed, MT5 convention)", () => {
  it("swap −2 is a COST: net = 100 − 7 − 0 + (−2) = 91", () => {
    const r = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 7,
      swap: -2,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.netAccount?.toFixed(2)).toBe("91.00");
    expect(r.swap.toFixed(2)).toBe("-2.00");
    expect(r.warnings.some((w) => w.code === "SWAP_SIGNED")).toBe(true);
  });

  it("swap +1.5 is a CREDIT: winning SELL net = 200 − 7 + 1.5 = 194.50", () => {
    const r = calculateForexPnl({
      ...baseInput,
      direction: "SHORT",
      exitPrice: "1.08300",
      spec: spec(),
      commission: 7,
      swap: 1.5,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.netAccount?.toFixed(2)).toBe("194.50");
  });

  it("other fees subtract too: 100 − 7 − 1.25 + 0 = 91.75", () => {
    const r = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 7,
      swap: 0,
      otherFees: 1.25,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.netAccount?.toFixed(2)).toBe("91.75");
  });

  it("positive pips but negative net → FEES_INVERT_PROFIT warning", () => {
    const r = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 150,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pipMovement.greaterThan(0)).toBe(true);
    expect(r.netAccount?.toFixed(2)).toBe("-50.00");
    expect(r.warnings.some((w) => w.code === "FEES_INVERT_PROFIT")).toBe(true);
  });
});

describe("different account currencies + quote conversion", () => {
  it("EURJPY into a JPY account: 0.5 lots, +50 pips → 25 000 JPY gross, 24 300 net", () => {
    const r = calculateForexPnl({
      direction: "LONG",
      entryPrice: "163.500",
      exitPrice: "164.000",
      volume: "0.5",
      pnlType: "REALIZED",
      spec: spec("EURJPY"),
      commission: 700,
      swap: 0,
      otherFees: 0,
      accountCurrency: "JPY",
      rateProvider: testRateProvider(),
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pipMovement.toFixed(1)).toBe("50.0");
    expect(r.grossQuote.toFixed(2)).toBe("25000.00");
    expect(r.netAccount?.toFixed(2)).toBe("24300.00");
  });

  it("EURJPY into an EUR account: 25 000 JPY → 153.6098 EUR gross via cross", () => {
    const r = calculateForexPnl({
      direction: "LONG",
      entryPrice: "163.500",
      exitPrice: "164.000",
      volume: "0.5",
      pnlType: "REALIZED",
      spec: spec("EURJPY"),
      commission: 0,
      swap: 0,
      otherFees: 0,
      accountCurrency: "EUR",
      rateProvider: testRateProvider(),
      rateOptions: RATE_OPTIONS,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.grossAccount?.toFixed(4)).toBe("153.6098");
    expect(r.conversion?.isCross).toBe(true);
    expect(r.conversion?.path).toEqual(["JPY", "USD", "EUR"]);
  });

  it("conversion unavailable → gross quote still returned, account figures null", () => {
    const r = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 7,
      swap: 0,
      otherFees: 0,
      accountCurrency: "BRL",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.grossQuote.toFixed(2)).toBe("100.00");
    expect(r.grossAccount).toBeNull();
    expect(r.netAccount).toBeNull();
    expect(r.conversionUnavailable).toContain("BRL");
  });
});

describe("realized vs unrealized + validation", () => {
  it("UNREALIZED flags the floating estimate", () => {
    const r = calculateForexPnl({
      ...baseInput,
      pnlType: "UNREALIZED",
      spec: spec(),
      commission: 0,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pnlType).toBe("UNREALIZED");
    expect(r.warnings.some((w) => w.code === "UNREALIZED_ESTIMATE")).toBe(true);
  });

  it("negative commission / non-finite swap rejected", () => {
    const r1 = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: -1,
      swap: 0,
      otherFees: 0,
    });
    expect(r1.ok).toBe(false);
    const r2 = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 0,
      swap: "abc",
      otherFees: 0,
    });
    expect(r2.ok).toBe(false);
    const r3 = calculateForexPnl({
      ...baseInput,
      spec: spec(),
      commission: 0,
      swap: 0,
      otherFees: -5,
    });
    expect(r3.ok).toBe(false);
  });

  it("zero prices rejected", () => {
    const r = calculateForexPnl({
      ...baseInput,
      entryPrice: 0,
      spec: spec(),
      commission: 0,
      swap: 0,
      otherFees: 0,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.code === "INVALID_INPUT")).toBe(true);
  });
});
