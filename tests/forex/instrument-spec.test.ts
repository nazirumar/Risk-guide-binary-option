/**
 * Phase 3 — Instrument specification system tests (spec §12).
 * Expected values hand-computed from the built-in defaults table.
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_FOREX_INSTRUMENTS,
  findDefaultSpec,
  resolveInstrumentSpec,
  selectSpecForBroker,
} from "@/lib/forex";

describe("forex instrument specifications — built-in defaults", () => {
  it("covers the spec §4 example instrument list", () => {
    const symbols = DEFAULT_FOREX_INSTRUMENTS.map((s) => s.symbol);
    expect(symbols).toEqual([
      "EURUSD",
      "GBPUSD",
      "USDJPY",
      "EURJPY",
      "GBPJPY",
      "AUDUSD",
      "USDCAD",
      "XAUUSD",
    ]);
  });

  it("EURUSD: 5-digit major, 0.0001 pip, 100 000 contract", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("EURUSD")! });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.pipSize).toBe(0.0001);
    expect(r.spec.pipetteSize).toBeCloseTo(0.00001, 8);
    expect(r.spec.tickSize).toBeCloseTo(0.00001, 8);
    expect(r.spec.pricePrecision).toBe(5);
    expect(r.spec.contractSize).toBe(100_000);
    expect(r.spec.base).toBe("EUR");
    expect(r.spec.quote).toBe("USD");
    expect(r.spec.volumeStep).toBe(0.01);
    expect(r.spec.source).toBe("BUILTIN_DEFAULT");
  });

  it("GBPUSD: same major geometry", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("GBPUSD")! });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.pipSize).toBe(0.0001);
    expect(r.spec.contractSize).toBe(100_000);
    expect(r.spec.base).toBe("GBP");
  });

  it("USDJPY: 3-digit JPY geometry, 0.01 pip", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("USDJPY")! });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.pipSize).toBe(0.01);
    expect(r.spec.pricePrecision).toBe(3);
    expect(r.spec.pipetteSize).toBeCloseTo(0.001, 8);
    expect(r.spec.quote).toBe("JPY");
  });

  it("EURJPY: minor JPY cross with JPY geometry", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("EURJPY")! });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.pipSize).toBe(0.01);
    expect(r.spec.base).toBe("EUR");
    expect(r.spec.quote).toBe("JPY");
    expect(r.spec.assetClass).toBe("MINOR");
  });

  it("XAUUSD: metal geometry with 100 oz contract (the broker-divergence instrument)", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("XAUUSD")! });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.pipSize).toBe(0.01);
    expect(r.spec.pricePrecision).toBe(2);
    expect(r.spec.contractSize).toBe(100);
    expect(r.spec.assetClass).toBe("METAL");
    expect(r.spec.volumeMax).toBe(20);
  });
});

describe("forex instrument specifications — configurability", () => {
  it("broker override: a 10-oz XAUUSD contract replaces the default", () => {
    // Some brokers quote gold with 10 oz contracts / different volume caps.
    const r = resolveInstrumentSpec({
      ...findDefaultSpec("XAUUSD")!,
      contractSize: 10,
      volumeMax: 50,
      source: "BROKER_OVERRIDE",
      brokerName: "BrokerB",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.contractSize).toBe(10);
    expect(r.spec.volumeMax).toBe(50);
    expect(r.spec.source).toBe("BROKER_OVERRIDE");
    expect(r.spec.brokerName).toBe("BrokerB");
    // pip geometry untouched by the override
    expect(r.spec.pipSize).toBe(0.01);
  });

  it("string inputs from DB/MT5 boundaries are normalized (e.g. '100000')", () => {
    const r = resolveInstrumentSpec({
      symbol: "EURUSD",
      displayName: "Euro / US Dollar",
      base: "eur",
      quote: "usd",
      contractSize: "100000",
      pipSize: "0.0001",
      volumeMin: "0.01",
      volumeMax: "100",
      volumeStep: "0.01",
      source: "MT5_BRIDGE",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.contractSize).toBe(100_000);
    expect(r.spec.base).toBe("EUR");
    expect(r.spec.source).toBe("MT5_BRIDGE");
  });

  it("case-insensitive symbol lookup", () => {
    expect(findDefaultSpec("eurusd")?.symbol).toBe("EURUSD");
  });

  it("unknown symbol with no data → INVALID_SPEC (no invented precision)", () => {
    const r = resolveInstrumentSpec({ symbol: "USDMXN", base: "USD", quote: "MXN" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "INVALID_SPEC")).toBe(true);
  });

  it("volumeMax < volumeMin → BAD_VOLUME_GRID error", () => {
    const r = resolveInstrumentSpec({
      ...findDefaultSpec("EURUSD")!,
      volumeMax: 0.5,
      volumeMin: 1,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "BAD_VOLUME_GRID")).toBe(true);
  });

  it("base == quote → BAD_BASE_QUOTE error", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("EURUSD")!, quote: "EUR" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.code === "BAD_BASE_QUOTE")).toBe(true);
  });

  it("non-ACTIVE trading status surfaces a warning", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("GBPJPY")!, tradingStatus: "CLOSE_ONLY" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings.some((w) => w.code === "INACTIVE_INSTRUMENT")).toBe(true);
  });

  it("missing margin rate AND leverage → UNKNOWN_MARGIN_RATE warning", () => {
    const r = resolveInstrumentSpec({ ...findDefaultSpec("USDCAD")!, maxLeverage: null });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings.some((w) => w.code === "UNKNOWN_MARGIN_RATE")).toBe(true);
  });
});

describe("forex instrument specifications — broker selection", () => {
  const candidates = [
    { ...findDefaultSpec("XAUUSD")! },
    { ...findDefaultSpec("XAUUSD")!, contractSize: 10, brokerName: "BrokerB" },
  ];

  it("picks the broker-specific spec when the broker matches", () => {
    const picked = selectSpecForBroker(candidates, "XAUUSD", "BrokerB");
    expect(picked?.brokerName).toBe("BrokerB");
    expect(picked?.contractSize).toBe(10);
  });

  it("falls back to the generic spec for an unknown broker", () => {
    const picked = selectSpecForBroker(candidates, "XAUUSD", "OtherBroker");
    expect(picked?.brokerName).toBeNull();
    expect(picked?.contractSize).toBe(100);
  });

  it("returns null for a symbol with no candidates", () => {
    expect(selectSpecForBroker(candidates, "USDTRY", null)).toBeNull();
  });
});
