/**
 * Phase 4 — Total open risk engine tests (§6 + §17 open-risk matrix).
 * Fixtures: EURUSD pip value 10 USD/lot; 20-pip stop × 1 lot = 200.
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec } from "@/lib/forex";
import { evaluateOpenRisk, type OpenPositionInput } from "@/lib/forex-risk/open-risk";
import { parseForexRiskProfile } from "@/lib/forex-risk/risk-profile";
import { RATE_OPTIONS, testRateProvider } from "../forex/helpers";

function spec(symbol = "EURUSD") {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

function pos(overrides: Partial<OpenPositionInput> = {}): OpenPositionInput {
  return {
    tradeId: "t1",
    symbol: "EURUSD",
    spec: spec(),
    direction: "LONG",
    volumeLots: 1,
    entryPrice: "1.08500",
    stopLossPrice: "1.08300", // 20 pips
    ...overrides,
  };
}

const args = {
  config: parseForexRiskProfile({
    maxRiskPerTradePercent: 1,
    maxTotalOpenRiskPercent: 2,
    maxOpenPositions: 2,
  }),
  basisValue: 10_000,
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
};

describe("open risk aggregation", () => {
  it("one position: initial = remaining = 200 USD (2% of 10k)", () => {
    const r = evaluateOpenRisk([pos()], args);
    expect(r.positions[0].initialRisk).toBeCloseTo(200, 6);
    expect(r.positions[0].remainingRisk).toBeCloseTo(200, 6);
    expect(r.totalOpenRisk).toBeCloseTo(200, 6);
    expect(r.totalOpenRiskPercent).toBeCloseTo(2, 6);
    expect(r.remainingOpenRisk).toBeCloseTo(0, 6); // cap = 2% = 200
  });

  it("multiple positions sum; mixed BUY/SELL both carry stop risk", () => {
    const r = evaluateOpenRisk(
      [
        pos({ tradeId: "a" }),
        pos({ tradeId: "b", direction: "SHORT", entryPrice: "1.08500", stopLossPrice: "1.08700" }),
      ],
      args,
    );
    expect(r.totalOpenRisk).toBeCloseTo(400, 6);
    expect(r.totalOpenRiskPercent).toBeCloseTo(4, 6);
    expect(r.evaluations.some((e) => e.code === "OPEN_RISK_LIMIT_EXCEEDED" && e.fired)).toBe(true); // 400 > 200 cap
    expect(r.evaluations.some((e) => e.code === "MAX_OPEN_POSITIONS_EXCEEDED" && e.fired)).toBe(
      false,
    ); // 2 = cap 2 → not exceeded
  });

  it("duplicate positions are dropped — never double-counted", () => {
    const r = evaluateOpenRisk([pos({ tradeId: "dup" }), pos({ tradeId: "dup" })], args);
    expect(r.positions.length).toBe(1);
    expect(r.totalOpenRisk).toBeCloseTo(200, 6);
    expect(r.assumptions.join(" ")).toContain("duplicate");
  });

  it("missing stop-loss: FULL_PER_TRADE_BUDGET policy risks the per-trade budget (never zero)", () => {
    const r = evaluateOpenRisk([pos({ tradeId: "nsl", stopLossPrice: null })], args);
    expect(r.positions[0].missingStopLoss).toBe(true);
    expect(r.missingStopLossTradeIds).toEqual(["nsl"]);
    // per-trade budget = 1% of 10 000 = 100
    expect(r.positions[0].remainingRisk).toBe(100);
    expect(r.totalOpenRisk).toBe(100);
    expect(r.evaluations.some((e) => e.code === "TRADE_RISK_MISSING_STOP_LOSS")).toBe(true);
  });

  it("missing stop-loss: REFERENCE_PRICE policy prices to the supplied adverse reference", () => {
    const cfg = parseForexRiskProfile({ missingStopLossPolicy: "REFERENCE_PRICE" });
    const r = evaluateOpenRisk(
      [pos({ tradeId: "nsl", stopLossPrice: null, referenceAdversePrice: "1.08000" })],
      {
        ...args,
        config: cfg,
      },
    );
    // 50 pips × 10 USD × 1 lot = 500
    expect(r.positions[0].remainingRisk).toBeCloseTo(500, 6);
  });

  it("no policy value at all → risk UNKNOWN (not zero) with a disclosed understatement", () => {
    const cfg = parseForexRiskProfile({ missingStopLossPolicy: "REFERENCE_PRICE" });
    const r = evaluateOpenRisk([pos({ tradeId: "nsl", stopLossPrice: null })], {
      ...args,
      config: cfg,
    });
    expect(r.positions[0].remainingRisk).toBeNull();
    expect(r.assumptions.join(" ")).toContain("UNKNOWN");
  });

  it("positions exceeding the individual limit are listed", () => {
    const cfg = parseForexRiskProfile({ maxRiskPerTradePercent: 0.5 }); // 50 budget
    const r = evaluateOpenRisk([pos({ tradeId: "big", volumeLots: 1, stopLossPrice: "1.08200" })], {
      ...args,
      config: cfg,
    }); // 30 pips → 300
    expect(r.positionsExceedingIndividualLimit).toEqual(["big"]);
  });

  it("initial vs remaining risk are distinct quantities", () => {
    // 30-pip initial stop, but the same position: remaining risk uses entry
    // (no current price in Phase 4) → equals initial here; the UNREALIZED
    // field stays null (no price) — proving they are separate fields.
    const r = evaluateOpenRisk([pos({ stopLossPrice: "1.08200" })], args);
    expect(r.positions[0].initialRisk).toBeCloseTo(300, 6);
    expect(r.positions[0].remainingRisk).toBeCloseTo(300, 6);
    expect(r.positions[0].unrealizedPnl).toBeNull();
  });

  it("conversion unavailable → risks null with the reason disclosed", () => {
    const r = evaluateOpenRisk([pos({ spec: spec("USDJPY") })], {
      ...args,
      accountCurrency: "BRL",
    });
    expect(r.positions[0].initialRisk).toBeNull();
    expect(r.positions[0].conversionUnavailable).toContain("BRL");
    expect(r.assumptions.join(" ")).toContain("UNKNOWN");
  });
});
