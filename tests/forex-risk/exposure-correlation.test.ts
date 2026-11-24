/**
 * Phase 4 — Currency exposure + correlation tests (§9/§10 + §17 matrix).
 * Exposure fixtures (1 lot = 100 000 units):
 *   BUY 1 EURUSD @1.0850 → +100 000 EUR, −108 500 USD
 *   SELL 0.5 EURUSD      → −50 000 EUR, +54 250 USD
 *   Net (both)           → +50 000 EUR, −54 250 USD
 */
import { describe, it, expect } from "vitest";
import { resolveInstrumentSpec, findDefaultSpec } from "@/lib/forex";
import { evaluateCurrencyExposure } from "@/lib/forex-risk/currency-exposure";
import {
  analyzeCorrelation,
  pearson,
  type CorrelationSeriesInput,
} from "@/lib/forex-risk/correlation";
import { RATE_OPTIONS, testRateProvider } from "../forex/helpers";

function spec(symbol: string) {
  const r = resolveInstrumentSpec({ ...findDefaultSpec(symbol)! });
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

const exposureArgs = {
  accountCurrency: "USD",
  rateProvider: testRateProvider(),
  rateOptions: RATE_OPTIONS,
  maxNetCurrencyExposurePercent: 60 as number | null,
};

describe("currency exposure", () => {
  it("BUY 1 EURUSD @1.0850 → +100 000 EUR / −108 500 USD (signs documented)", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "a",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "LONG",
          volumeLots: 1,
          price: "1.0850",
        },
      ],
      exposureArgs,
    );
    const eur = r.byCurrency.find((c) => c.currency === "EUR")!;
    const usd = r.byCurrency.find((c) => c.currency === "USD")!;
    expect(eur.netNative).toBeCloseTo(100_000, 4);
    expect(eur.grossNative).toBeCloseTo(100_000, 4);
    expect(usd.netNative).toBeCloseTo(-108_500, 4);
    expect(usd.netInAccount).toBeCloseTo(-108_500, 4); // USD = account currency (identity)
  });

  it("BUY + SELL EURUSD nets toward zero — real exposure, not pair counting", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "a",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "LONG",
          volumeLots: 1,
          price: "1.0850",
        },
        {
          tradeId: "b",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "SHORT",
          volumeLots: 0.5,
          price: "1.0850",
        },
      ],
      exposureArgs,
    );
    const eur = r.byCurrency.find((c) => c.currency === "EUR")!;
    expect(eur.netNative).toBeCloseTo(50_000, 4); // 100k − 50k
    expect(eur.grossNative).toBeCloseTo(150_000, 4); // 100k + 50k
    // One position would show the same pair count — the engine does not.
    expect(r.byCurrency.find((c) => c.currency === "USD")!.netNative).toBeCloseTo(-54_250, 4);
  });

  it("GBPJPY legs: LONG 1 lot @ 189.500 → +100 000 GBP, −18 950 000 JPY", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "g",
          symbol: "GBPJPY",
          spec: spec("GBPJPY"),
          direction: "LONG",
          volumeLots: 1,
          price: "189.500",
        },
      ],
      exposureArgs,
    );
    expect(r.byCurrency.find((c) => c.currency === "GBP")!.netNative).toBeCloseTo(100_000, 4);
    expect(r.byCurrency.find((c) => c.currency === "JPY")!.netNative).toBeCloseTo(-18_950_000, 4);
    // JPY→USD via the test rate table: 18 950 000 × (1/150) = 126 333.33
    expect(r.byCurrency.find((c) => c.currency === "JPY")!.netInAccount).toBeCloseTo(
      -(18_950_000 / 150),
      2,
    );
  });

  it("multiple positions across related currencies aggregate per currency", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "a",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "LONG",
          volumeLots: 1,
          price: "1.0850",
        },
        {
          tradeId: "b",
          symbol: "USDJPY",
          spec: spec("USDJPY"),
          direction: "SHORT",
          volumeLots: 1,
          price: "150.000",
        },
      ],
      exposureArgs,
    );
    // SELL 1 USDJPY: base USD −100 000; quote JPY +15 000 000
    expect(r.byCurrency.find((c) => c.currency === "USD")!.netNative).toBeCloseTo(
      -100_000 + -108_500,
      4,
    );
    expect(r.byCurrency.find((c) => c.currency === "JPY")!.netNative).toBeCloseTo(15_000_000, 4);
  });

  it("by-symbol + by-direction summaries", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "a",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "LONG",
          volumeLots: 1,
          price: "1.0850",
        },
        {
          tradeId: "b",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "SHORT",
          volumeLots: 0.5,
          price: "1.0850",
        },
      ],
      exposureArgs,
    );
    const sym = r.bySymbol.find((s) => s.symbol === "EURUSD")!;
    expect(sym.longBaseUnits).toBe(100_000);
    expect(sym.shortBaseUnits).toBe(50_000);
    expect(sym.dominantDirection).toBe("LONG");
    expect(r.byDirection.LONG).toBe(100_000);
    expect(r.byDirection.SHORT).toBe(50_000);
  });

  it("missing conversion (BRL account) preserves native exposure and flags valuation", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "a",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "LONG",
          volumeLots: 1,
          price: "1.0850",
        },
      ],
      {
        ...exposureArgs,
        accountCurrency: "BRL",
        maxNetCurrencyExposurePercent: 50,
      },
    );
    const eur = r.byCurrency.find((c) => c.currency === "EUR")!;
    expect(eur.netNative).toBeCloseTo(100_000, 4); // native preserved
    expect(eur.valuationAvailable).toBe(false);
    expect(eur.valuationUnavailableReason).toContain("BRL");
    expect(r.totalGrossInAccount).toBeNull();
    // Concentration NOT evaluated when valuation is incomplete (no invented %).
    expect(r.evaluationCodes.every((e) => !e.fired)).toBe(true);
    expect(r.assumptions.join(" ")).toContain("NATIVE");
  });

  it("concentration rule fires on a dominant currency (real exposure share)", () => {
    const r = evaluateCurrencyExposure(
      [
        {
          tradeId: "a",
          symbol: "EURUSD",
          spec: spec("EURUSD"),
          direction: "LONG",
          volumeLots: 1,
          price: "1.0850",
        },
      ],
      {
        ...exposureArgs,
        maxNetCurrencyExposurePercent: 40,
      },
    );
    // EUR share of gross: 108 500 / (108 500 + 108 500) = 50% > 40%
    expect(r.evaluationCodes.some((e) => e.code === "CURRENCY_CONCENTRATION" && e.fired)).toBe(
      true,
    );
    expect(r.concentration.currency).toBe("EUR");
  });
});

describe("correlation engine (§10 — no invented data)", () => {
  const up = [1, 2, 3, 4, 5, 6, 7, 8];

  it("pearson: perfect positive = 1; perfect negative = −1", () => {
    expect(
      pearson(
        up,
        up.map((v) => v * 2),
      ),
    ).toBeCloseTo(1, 10);
    expect(pearson(up, [...up].reverse())).toBeCloseTo(-1, 10);
  });

  it("pearson: hand-computed 0.8 fixture", () => {
    // x=[1..5], y=[1,3,2,5,4] → 8/√(10×10) = 0.8
    expect(pearson([1, 2, 3, 4, 5], [1, 3, 2, 5, 4])).toBeCloseTo(0.8, 10);
  });

  it("pearson: undefined for constant series, NaN inputs, length mismatch", () => {
    expect(pearson([1, 1, 1, 1], [1, 2, 3, 4])).toBeNull();
    expect(pearson([1, NaN, 3], [1, 2, 3])).toBeNull();
    expect(pearson([1, 2, 3], [1, 2])).toBeNull();
  });

  function series(symbol: string, returns: number[]): CorrelationSeriesInput {
    return { symbol, returns, asOf: new Date("2026-11-24T00:00:00.000Z"), source: "TEST_FEED" };
  }

  it("strong positive correlation + same-way positions → concentration event", () => {
    const a = analyzeCorrelation(
      [
        series("EURUSD", up),
        series(
          "GBPUSD",
          up.map((v) => v * 1.5),
        ),
      ],
      [
        { symbol: "EURUSD", direction: "LONG" },
        { symbol: "GBPUSD", direction: "LONG" },
      ],
      { lookback: 8, minObservations: 5, threshold: 0.7, now: new Date() },
    );
    const pair = a.pairs[0];
    expect(pair.status).toBe("OK");
    expect(pair.coefficient).toBeCloseTo(1, 8);
    expect(a.groups.length).toBe(1);
    expect(a.groups[0].symbols).toEqual(["EURUSD", "GBPUSD"]);
    expect(a.evaluationCodes.some((e) => e.code === "CORRELATION_CONCENTRATION" && e.fired)).toBe(
      true,
    );
    expect(pair.caveat).toContain("not a hedge calculation");
    expect(pair.sources).toEqual(["TEST_FEED", "TEST_FEED"]);
    expect(pair.dataTimestamp).toBe("2026-11-24T00:00:00.000Z");
  });

  it("strong NEGATIVE correlation + opposing positions → warning that it is not protection", () => {
    const a = analyzeCorrelation(
      [series("EURUSD", up), series("USDCHF", [...up].reverse())],
      [
        { symbol: "EURUSD", direction: "LONG" },
        { symbol: "USDCHF", direction: "SHORT" },
      ],
      { lookback: 8, minObservations: 5, threshold: 0.7, now: new Date() },
    );
    expect(a.pairs[0].coefficient).toBeCloseTo(-1, 8);
    expect(a.groups.length).toBe(1); // |r| ≥ threshold groups regardless of sign
    expect(a.pairs[0].concentrationWarning).toContain("does not guarantee protection");
  });

  it("weak correlation → no group, no event", () => {
    const a = analyzeCorrelation(
      [series("EURUSD", [1, 2, 3, 4, 5, 6, 7, 8]), series("AUDUSD", [8, 3, 6, 1, 7, 2, 5, 4])],
      [
        { symbol: "EURUSD", direction: "LONG" },
        { symbol: "AUDUSD", direction: "LONG" },
      ],
      { lookback: 8, minObservations: 5, threshold: 0.7, now: new Date() },
    );
    expect(a.pairs[0].status).toBe("OK");
    expect(Math.abs(a.pairs[0].coefficient!)).toBeLessThan(0.7);
    expect(a.groups.length).toBe(0);
    expect(a.evaluationCodes.length).toBe(0);
  });

  it("insufficient observations → INSUFFICIENT_DATA, coefficient null (never invented)", () => {
    const a = analyzeCorrelation([series("EURUSD", [1, 2, 3]), series("GBPUSD", [3, 2, 1])], [], {
      lookback: 8,
      minObservations: 10,
      threshold: 0.7,
      now: new Date(),
    });
    expect(a.pairs[0].status).toBe("INSUFFICIENT_DATA");
    expect(a.pairs[0].coefficient).toBeNull();
    expect(a.assumptions.join(" ")).toContain("INSUFFICIENT_DATA");
  });

  it("invalid price series (NaN / constant) → INVALID_SERIES", () => {
    const a = analyzeCorrelation(
      [series("EURUSD", [1, NaN, 3, 4, 5, 6]), series("GBPUSD", [1, 2, 3, 4, 5, 6])],
      [],
      { lookback: 8, minObservations: 5, threshold: 0.7, now: new Date() },
    );
    expect(a.pairs[0].status).toBe("INVALID_SERIES");
    const b = analyzeCorrelation(
      [series("EURUSD", [2, 2, 2, 2, 2, 2]), series("GBPUSD", [1, 2, 3, 4, 5, 6])],
      [],
      { lookback: 8, minObservations: 5, threshold: 0.7, now: new Date() },
    );
    expect(b.pairs[0].status).toBe("INVALID_SERIES");
  });

  it("lookback trims to the last N observations", () => {
    const a = analyzeCorrelation(
      [series("EURUSD", [9, 9, 9, ...up]), series("GBPUSD", [9, 9, 9, ...up])],
      [],
      { lookback: 8, minObservations: 5, threshold: 0.7, now: new Date() },
    );
    expect(a.pairs[0].observationsUsed).toBe(8);
    expect(a.pairs[0].coefficient).toBeCloseTo(1, 8);
  });
});
