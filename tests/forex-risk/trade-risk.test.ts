/**
 * Phase 4 — Individual trade risk evaluation tests (§5 + §17 individual matrix).
 * All fixtures independently computed:
 *   EURUSD pip value 10 USD/lot; 15-pip stop → 150 risk/lot → 0.1 lot = 15.
 *   Spec §5 example: equity 1000, 1% cap → permitted 10; proposed 15 →
 *   BLOCK, excess 5.
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec, type ForexInstrumentSpec } from "@/lib/forex";
import { evaluateTradeRiskLimits } from "@/lib/forex-risk/trade-risk";
import { emptyForexRiskProfile, parseForexRiskProfile } from "@/lib/forex-risk";
import { RATE_OPTIONS, testRateProvider, TEST_NOW } from "../forex/helpers";

function spec(symbol = "EURUSD") {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

function profile(input: Record<string, unknown> = {}) {
  return parseForexRiskProfile({ ...emptyForexRiskProfile(), ...input });
}

const account = {
  basisValue: 1000,
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
};

describe("the §5 example — risk above the per-trade cap blocks", () => {
  it("equity $1000, 1% cap (=$10), proposed risk $15 → BLOCK with excess $5", () => {
    // 0.1 lots × 15 pips × 10 USD/pip/lot = 15 USD (SL 1.08350 = 15 pips)
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08350",
        volumeLots: 0.1,
        estimatedCostsPerLot: 0,
      },
      account,
      profile({ maxRiskPerTradePercent: 1 }),
      false,
    );
    expect(r.proposedRisk).toBeCloseTo(15, 6);
    expect(r.permittedRisk).toBe(10);
    const v = r.evaluations.find((e) => e.code === "TRADE_RISK_EXCEEDS_LIMIT");
    expect(v?.fired).toBe(true);
    expect(v?.action).toBe("BLOCK");
    expect(v?.details?.proposedRisk).toBe("15.00");
    expect(v?.details?.permittedRisk).toBe("10.00");
    expect(v?.details?.excessRisk).toBe("5.00");
    expect(v?.details?.riskPercent).toBe("1.500");
  });

  it("risk within limits → no violation", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08400",
        volumeLots: 0.1,
        estimatedCostsPerLot: 0,
      },
      account,
      profile({ maxRiskPerTradePercent: 1 }),
      false,
    );
    // 10 pips × 10 × 0.1 = 10 USD = exactly the cap → NOT exceeded (>= fires)
    expect(r.proposedRisk).toBeCloseTo(10, 6);
    expect(r.evaluations.find((e) => e.code === "TRADE_RISK_EXCEEDS_LIMIT")?.fired ?? false).toBe(
      false,
    );
  });

  it("fixed-cash cap binds when tighter than the percentage", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08000",
        volumeLots: 0.1,
        estimatedCostsPerLot: 0,
      },
      { ...account, basisValue: 10_000 },
      profile({ maxRiskPerTradePercent: 2, maxFixedCashRisk: 12 }),
      false,
    );
    expect(r.permittedRisk).toBe(12); // min(200, 12)
    expect(r.evaluations.find((e) => e.code === "TRADE_RISK_EXCEEDS_LIMIT")?.fired).toBe(true); // 15 > 12
  });

  it("loss-streak reduction shrinks the budget and can block a previously-passing trade", () => {
    const p = profile({ maxRiskPerTradePercent: 2, lossStreakRiskReductionPercent: 50 }); // 2% of 1000 = 20
    const common = {
      spec: spec(),
      direction: "LONG" as const,
      entryPrice: "1.08500",
      stopLossPrice: "1.08350",
      volumeLots: 0.1,
      estimatedCostsPerLot: 0,
    };
    const normal = evaluateTradeRiskLimits(common, account, p, false);
    expect(
      normal.evaluations.find((e) => e.code === "TRADE_RISK_EXCEEDS_LIMIT")?.fired ?? false,
    ).toBe(false); // 15 ≤ 20
    const reduced = evaluateTradeRiskLimits(common, account, p, true); // −50% → 10
    expect(reduced.permittedRisk).toBe(10);
    expect(reduced.evaluations.find((e) => e.code === "TRADE_RISK_EXCEEDS_LIMIT")?.fired).toBe(
      true,
    ); // 15 > 10
  });
});

describe("stop-loss requirements", () => {
  it("missing SL with requireStopLoss → TRADE_RISK_MISSING_STOP_LOSS (BLOCK by default); risk NOT computed as zero", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: null,
        volumeLots: 0.1,
      },
      account,
      profile({ requireStopLoss: true }),
      false,
    );
    const v = r.evaluations.find((e) => e.code === "TRADE_RISK_MISSING_STOP_LOSS");
    expect(v?.fired).toBe(true);
    expect(r.proposedRisk).toBeNull(); // unbounded, not zero
    expect(r.assumptions.join(" ")).toContain("UNBOUNDED");
  });

  it("requireStopLoss=false → no violation but the unbounded-risk assumption stays", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: null,
        volumeLots: 0.1,
      },
      account,
      profile({ requireStopLoss: false }),
      false,
    );
    expect(
      r.evaluations.find((e) => e.code === "TRADE_RISK_MISSING_STOP_LOSS")?.fired ?? false,
    ).toBe(false);
    expect(r.assumptions.join(" ")).toContain("UNBOUNDED");
  });

  it("stop below the minimum distance → MIN_STOP_LOSS_DISTANCE", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08490",
        volumeLots: 0.1,
      }, // 1 pip
      account,
      profile({ minStopLossPips: 5 }),
      false,
    );
    const v = r.evaluations.find((e) => e.code === "MIN_STOP_LOSS_DISTANCE");
    expect(v?.fired).toBe(true);
    expect(v?.details?.stopLossPips).toBe("1.0");
    expect(v?.details?.minimumPips).toBe("5");
  });
});

describe("size + validity", () => {
  it("volume above maxLots → TRADE_SIZE_LIMIT", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08300",
        volumeLots: 5,
      },
      account,
      profile({ maxLots: 2 }),
      false,
    );
    expect(r.evaluations.find((e) => e.code === "TRADE_SIZE_LIMIT")?.fired).toBe(true);
  });

  it("invalid prices/volume → TRADE_RISK_INVALID with values disclosed", () => {
    const r1 = evaluateTradeRiskLimits(
      { spec: spec(), direction: "LONG", entryPrice: "-1", stopLossPrice: "1.08", volumeLots: 1 },
      account,
      profile(),
      false,
    );
    expect(r1.evaluations[0].code).toBe("TRADE_RISK_INVALID");
    const r2 = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08",
        volumeLots: 0,
      },
      account,
      profile(),
      false,
    );
    expect(r2.evaluations[0].code).toBe("TRADE_RISK_INVALID");
    expect(r2.evaluations[0].message).toContain("volume");
  });

  it("degenerate spec → TRADE_RISK_INVALID", () => {
    const bad = { ...spec(), pipSize: 0, contractSize: 0 } as ForexInstrumentSpec;
    const r = evaluateTradeRiskLimits(
      { spec: bad, direction: "LONG", entryPrice: "1.08500", stopLossPrice: "1.08", volumeLots: 1 },
      account,
      profile(),
      false,
    );
    expect(r.evaluations[0].code).toBe("TRADE_RISK_INVALID");
    expect(r.evaluations[0].message).toContain("invalid");
  });
});

describe("conversion data", () => {
  it("missing conversion path → TRADE_RISK_INVALID (no guessed risk)", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec("USDJPY"),
        direction: "SHORT",
        entryPrice: "150.000",
        stopLossPrice: "150.200",
        volumeLots: 1,
      },
      { ...account, accountCurrency: "BRL" },
      profile({ maxRiskPerTradePercent: 1 }),
      false,
    );
    const v = r.evaluations.find((e) => e.code === "TRADE_RISK_INVALID");
    expect(v?.fired).toBe(true);
    expect(v?.message).toContain("unavailable");
  });

  it("JPY-quoted pair into a JPY account: 20-pip stop, 1 lot → 20 000 JPY risk", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec("USDJPY"),
        direction: "SHORT",
        entryPrice: "150.000",
        stopLossPrice: "150.200",
        volumeLots: 1,
        estimatedCostsPerLot: 0,
      },
      { ...account, accountCurrency: "JPY", basisValue: 5_000_000 },
      profile({ maxRiskPerTradePercent: 1 }),
      false,
    );
    expect(r.proposedRisk).toBeCloseTo(20_000, 4);
    expect(r.proposedRiskPercent).toBeCloseTo(0.4, 4); // 20 000 / 5 000 000
    expect(r.evaluations.find((e) => e.code === "TRADE_RISK_EXCEEDS_LIMIT")?.fired ?? false).toBe(
      false,
    );
  });

  it("costs join the risk figure: 15 pips + 7/lot costs × 0.1 lot = 15.7", () => {
    const r = evaluateTradeRiskLimits(
      {
        spec: spec(),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08350",
        volumeLots: 0.1,
        estimatedCostsPerLot: 7,
      },
      account,
      profile({ maxRiskPerTradePercent: 100 }),
      false,
    );
    expect(r.proposedRisk).toBeCloseTo(15.7, 6);
  });

  it("estimated-rate warnings from the conversion layer surface on the evaluation", () => {
    const provider = testRateProvider();
    // Direct EUR→USD quote is available → identity for USD accounts; use EUR
    // account to force a conversion whose metadata carries provenance.
    const r = evaluateTradeRiskLimits(
      {
        spec: spec("EURUSD"),
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08000",
        volumeLots: 1,
        estimatedCostsPerLot: 0,
      },
      {
        basisValue: 10_000,
        accountCurrency: "EUR",
        rateProvider: provider,
        rateOptions: { now: TEST_NOW, maxAgeMs: 15 * 60 * 1000 },
      },
      profile({ maxRiskPerTradePercent: 100 }),
      false,
    );
    expect(r.proposedRisk).not.toBeNull();
    expect(r.assumptions.join(" ")).toContain("path USD→EUR");
  });
});
