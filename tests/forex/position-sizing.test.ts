/**
 * Phase 3 — Position sizing engine tests (spec §12 sizing matrix).
 * All expected figures independently computed (Python decimal):
 *   riskPerLot = 20 pips × 10 USD + 7 costs = 207
 *   1%  of 10000 = 100 → theo 0.483092 → norm 0.48 → actual 99.36 (0.9936%)
 *   fixed 50      → theo 0.241546 → norm 0.24 → actual 49.68
 *   0.5% of 9000 = 45 → theo 0.217391 → norm 0.21 → actual 43.47
 *   budget 1.5, risk/lot 200 → theo 0.0075 < min 0.01 → MIN_LOT_EXCEEDS_RISK (min risk 2.00)
 *   0.999 theo → 0.99 (never rounds up)
 */
import { describe, it, expect } from "vitest";
import {
  resolveInstrumentSpec,
  findDefaultSpec,
  calculatePositionSize,
  normalizeVolume,
} from "@/lib/forex";
import { RATE_OPTIONS, testRateProvider } from "./helpers";

function spec(symbol: string, overrides: Record<string, unknown> = {}) {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)!, ...overrides });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

const baseInput = {
  symbol: "EURUSD",
  basis: "BALANCE" as const,
  basisValue: 10_000,
  riskPercentage: 1,
  entryPrice: "1.08500",
  stopLossPrice: "1.08300", // 20 pips
  estimatedCostsPerLot: 7, // round turn
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
};

describe("percentage risk (mode A)", () => {
  it("1% of 10 000 USD balance, 20-pip stop, 7/lot costs → 0.48 lots, 99.36 risk", () => {
    const r = calculatePositionSize({ ...baseInput, spec: spec("EURUSD") });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.intendedRiskAmount.toFixed(2)).toBe("100.00");
    expect(r.stopLossDistancePips.toFixed(1)).toBe("20.0");
    expect(r.pipValuePerLot.toFixed(2)).toBe("10.00");
    expect(r.theoreticalLots.toFixed(6)).toBe("0.483092");
    expect(r.normalizedLots.toFixed(2)).toBe("0.48");
    expect(r.estimatedActualRisk.toFixed(2)).toBe("99.36");
    expect(r.estimatedActualRiskPercentage.toFixed(4)).toBe("0.9936");
    expect(r.remainingRiskBudget.toFixed(2)).toBe("0.64");
    expect(r.riskBasis).toBe("BALANCE");
    expect(r.riskPercentage?.toFixed(0)).toBe("1");
  });

  it("0.5% risk on a 9 000 USD EQUITY basis → 0.21 lots, 43.47 risk", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      basis: "EQUITY",
      basisValue: 9000,
      riskPercentage: 0.5,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.intendedRiskAmount.toFixed(2)).toBe("45.00");
    expect(r.normalizedLots.toFixed(2)).toBe("0.21");
    expect(r.estimatedActualRisk.toFixed(2)).toBe("43.47");
    expect(r.riskBasis).toBe("EQUITY");
  });

  it("risk never exceeds the budget: 0.999 theoretical lots floors to 0.99 (never up)", () => {
    // budget 206.93 → theo = 206.93/207 = 0.99966… → must normalize DOWN to 0.99
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      fixedCashRisk: 206.93,
      riskPercentage: undefined,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.theoreticalLots.toFixed(4)).toBe("0.9997");
    expect(r.normalizedLots.toFixed(2)).toBe("0.99");
    expect(
      r.estimatedActualRisk.lessThan(r.intendedRiskAmount) ||
        r.estimatedActualRisk.equals(r.intendedRiskAmount),
    ).toBe(true);
  });
});

describe("fixed-cash risk (mode B)", () => {
  it("fixed 50 USD → 0.24 lots, 49.68 actual risk", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      fixedCashRisk: 50,
      riskPercentage: undefined,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.intendedRiskAmount.toFixed(2)).toBe("50.00");
    expect(r.riskPercentage).toBeNull();
    expect(r.theoreticalLots.toFixed(6)).toBe("0.241546");
    expect(r.normalizedLots.toFixed(2)).toBe("0.24");
    expect(r.estimatedActualRisk.toFixed(2)).toBe("49.68");
  });

  it("both modes at once → AMBIGUOUS_RISK_MODE", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      fixedCashRisk: 50,
      riskPercentage: 1,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "AMBIGUOUS_RISK_MODE")).toBe(true);
  });

  it("neither mode → NO_RISK_MODE", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      riskPercentage: undefined,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "NO_RISK_MODE")).toBe(true);
  });
});

describe("broker volume normalization", () => {
  it("floors onto the {min, min+step, …} grid, not a raw step grid", () => {
    // min 0.1, step 0.1: theo 0.483 → 0.1 + floor(0.383/0.1)×0.1 = 0.4
    const s = spec("EURUSD", { volumeMin: 0.1, volumeStep: 0.1 });
    const r = calculatePositionSize({ ...baseInput, spec: s });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.normalizedLots.toFixed(2)).toBe("0.40");
  });

  it("normalizeVolume rejects below-minimum volumes (never bumps up)", () => {
    const s = spec("EURUSD");
    expect(normalizeVolume("0.005", s)).toBeNull();
    expect(normalizeVolume("0", s)).toBeNull();
    expect(normalizeVolume("-1", s)).toBeNull();
  });

  it("normalizeVolume clamps to volumeMax", () => {
    const s = spec("EURUSD"); // max 100
    expect(normalizeVolume("500", s)?.toFixed(2)).toBe("100.00");
  });

  it("theoretical above the broker max is clamped DOWN with a warning", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      fixedCashRisk: 100_000,
      riskPercentage: undefined,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.normalizedLots.toFixed(2)).toBe("100.00");
    expect(r.warnings.some((w) => w.code === "MAX_LOT_APPLIED")).toBe(true);
  });
});

describe("minimum-lot rejection — the budget guard", () => {
  it("min lot would risk 2.00 > budget 1.50 → rejected with the math disclosed", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      fixedCashRisk: 1.5,
      riskPercentage: undefined,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const err = r.errors.find((e) => e.code === "MIN_LOT_EXCEEDS_RISK");
    expect(err).toBeDefined();
    expect(err?.details?.estimatedRiskAtMinimum).toBe("2.07");
    expect(err?.details?.intendedRisk).toBe("1.50");
    expect(err?.message).toContain("NOT increased");
  });

  it("a JPY account without a conversion path → PIP_VALUE_UNAVAILABLE, not a guessed size", () => {
    const r = calculatePositionSize({ ...baseInput, spec: spec("EURUSD"), accountCurrency: "BRL" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "PIP_VALUE_UNAVAILABLE")).toBe(true);
  });
});

describe("stop-distance and cost handling", () => {
  it("very small stop (0.5 pip) → TINY_STOP_DISTANCE warning; sizing still computed", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      stopLossPrice: "1.08495",
      estimatedCostsPerLot: 0,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stopLossDistancePips.toFixed(1)).toBe("0.5");
    expect(r.warnings.some((w) => w.code === "TINY_STOP_DISTANCE")).toBe(true);
    expect(r.theoreticalLots.toFixed(2)).toBe("20.00"); // 100 / (0.5 × 10)
  });

  it("zero stop distance (SL = entry) → STOP_EQUALS_ENTRY", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      stopLossPrice: "1.08500",
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "STOP_EQUALS_ENTRY")).toBe(true);
  });

  it("costs default to spec commission × 2 when no explicit costs", () => {
    const s = spec("EURUSD", { commissionPerLot: 3.5 });
    const r = calculatePositionSize({ ...baseInput, spec: s, estimatedCostsPerLot: null });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.estimatedCostsPerLot.toFixed(2)).toBe("7.00");
  });

  it("no costs anywhere → COSTS_UNKNOWN warning and 0-cost math", () => {
    const r = calculatePositionSize({
      ...baseInput,
      spec: spec("EURUSD"),
      estimatedCostsPerLot: null,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.estimatedCostsPerLot.toFixed(2)).toBe("0.00");
    expect(r.warnings.some((w) => w.code === "COSTS_UNKNOWN")).toBe(true);
  });

  it("invalid inputs produce structured errors (negative pct, bad prices)", () => {
    const r1 = calculatePositionSize({ ...baseInput, spec: spec("EURUSD"), riskPercentage: 0 });
    expect(r1.ok).toBe(false);
    const r2 = calculatePositionSize({ ...baseInput, spec: spec("EURUSD"), entryPrice: "-1" });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errors.some((e) => e.code === "INVALID_ENTRY")).toBe(true);
    const r3 = calculatePositionSize({ ...baseInput, spec: spec("EURUSD"), basisValue: 0 });
    expect(r3.ok).toBe(false);
  });
});

describe("conversion metadata reaches the result", () => {
  it("EUR account sizing carries the inverse-conversion path + warnings", () => {
    const r = calculatePositionSize({ ...baseInput, spec: spec("EURUSD"), accountCurrency: "EUR" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.conversionPath).toEqual(["USD", "EUR"]);
    expect(r.conversionEstimated).toBe(false);
    // pip value per lot in EUR: 10 × (1/1.085) = 9.2166
    expect(r.pipValuePerLot.toFixed(4)).toBe("9.2166");
  });
});
