/**
 * Phase 3 — Pip & pipette calculator tests (spec §12).
 * The two canonical examples are from the Phase 3 spec §5; every expected
 * number was hand-computed.
 */
import { describe, it, expect } from "vitest";
import {
  resolveInstrumentSpec,
  findDefaultSpec,
  pipDistance,
  pipetteDistance,
  priceDistance,
  positionPipMovement,
  positionPipetteMovement,
  positionPriceMovement,
  pipsToPriceOffset,
  priceAtPips,
  snapToTick,
  roundToPrecision,
} from "@/lib/forex";

const eurusd = resolveInstrumentSpec({ ...findDefaultSpec("EURUSD")! });
const usdjpy = resolveInstrumentSpec({ ...findDefaultSpec("USDJPY")! });
const xauusd = resolveInstrumentSpec({ ...findDefaultSpec("XAUUSD")! });

function spec(r: ReturnType<typeof resolveInstrumentSpec>) {
  if (!r.ok) throw new Error(r.errors[0]?.message);
  return r.spec;
}

describe("pip distance — the two spec §5 examples", () => {
  it("EURUSD 1.08500 → 1.08600 = 10 pips (pip 0.0001)", () => {
    expect(pipDistance("1.08500", "1.08600", spec(eurusd)).toFixed(6)).toBe("10.000000");
  });

  it("USDJPY 150.000 → 150.100 = 10 pips (pip 0.01)", () => {
    expect(pipDistance("150.000", "150.100", spec(usdjpy)).toFixed(6)).toBe("10.000000");
  });

  it("XAUUSD 1934.55 → 1934.85 = 30 pips (pip 0.01)", () => {
    expect(pipDistance("1934.55", "1934.85", spec(xauusd)).toFixed(6)).toBe("30.000000");
  });

  it("distance is direction-blind (abs)", () => {
    expect(pipDistance("1.08600", "1.08500", spec(eurusd)).toFixed(6)).toBe("10.000000");
  });

  it("pipette distance = 10× pips", () => {
    expect(pipetteDistance("1.08500", "1.08600", spec(eurusd)).toFixed(4)).toBe("100.0000");
    expect(pipetteDistance("150.000", "150.100", spec(usdjpy)).toFixed(4)).toBe("100.0000");
  });

  it("raw price distance", () => {
    expect(priceDistance("1.08500", "1.08600").toFixed(6)).toBe("0.001000");
  });

  it("custom pip size is honored, not assumed", () => {
    const custom = resolveInstrumentSpec({
      symbol: "EURUSD",
      displayName: "Custom",
      base: "EUR",
      quote: "USD",
      pipSize: 0.0005, // a broker with 5-pip conventions (exotic feed)
      contractSize: 100000,
      volumeMin: 0.01,
      volumeMax: 100,
      volumeStep: 0.01,
    });
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;
    // 1.08500 → 1.08750 = 0.00250 = 5 pips at pipSize 0.0005
    expect(pipDistance("1.08500", "1.08750", custom.spec).toFixed(4)).toBe("5.0000");
  });
});

describe("direction-aware movement", () => {
  it("LONG 1.08500 → 1.08600 = +10 pips", () => {
    expect(positionPipMovement("1.08500", "1.08600", "LONG", spec(eurusd)).toFixed(2)).toBe(
      "10.00",
    );
    expect(positionPriceMovement("1.08500", "1.08600", "LONG").toFixed(6)).toBe("0.001000");
  });

  it("SHORT 1.08500 → 1.08600 = −10 pips (adverse)", () => {
    expect(positionPipMovement("1.08500", "1.08600", "SHORT", spec(eurusd)).toFixed(2)).toBe(
      "-10.00",
    );
    expect(positionPriceMovement("1.08500", "1.08600", "SHORT").toFixed(6)).toBe("-0.001000");
  });

  it("SHORT 150.000 → 149.800 = +20 pips favorable", () => {
    expect(positionPipMovement("150.000", "149.800", "SHORT", spec(usdjpy)).toFixed(2)).toBe(
      "20.00",
    );
  });

  it("pipette movement", () => {
    expect(positionPipetteMovement("1.08500", "1.08600", "LONG", spec(eurusd)).toFixed(1)).toBe(
      "100.0",
    );
  });
});

describe("price ⇄ pip translation + tick snapping", () => {
  it("pipsToPriceOffset: 20 pips EURUSD = 0.00200", () => {
    expect(pipsToPriceOffset(20, spec(eurusd)).toFixed(6)).toBe("0.002000");
  });

  it("priceAtPips LONG: entry 1.08500 + 20 pips = 1.08700", () => {
    expect(priceAtPips("1.08500", 20, "LONG", spec(eurusd)).toFixed(5)).toBe("1.08700");
  });

  it("priceAtPips SHORT: entry 1.08500 − 20 pips = 1.08300", () => {
    expect(priceAtPips("1.08500", 20, "SHORT", spec(eurusd)).toFixed(5)).toBe("1.08300");
  });

  it("priceAtPips JPY: entry 150.000 + 20 pips = 150.200", () => {
    expect(priceAtPips("150.000", 20, "LONG", spec(usdjpy)).toFixed(3)).toBe("150.200");
  });

  it("snapToTick leaves on-grid prices untouched", () => {
    const r = snapToTick("1.08694", spec(eurusd));
    expect(r.snapped).toBe(false);
    expect(r.price.toFixed(5)).toBe("1.08694");
  });

  it("snapToTick rounds to the NEAREST tick and discloses the move (1.086937 → 1.08694)", () => {
    const r = snapToTick("1.086937", spec(eurusd));
    expect(r.snapped).toBe(true);
    expect(r.price.toFixed(5)).toBe("1.08694");
    expect(r.original.toFixed(6)).toBe("1.086937");
  });

  it("roundToPrecision uses the instrument's quote digits", () => {
    expect(roundToPrecision("1.086937", spec(eurusd)).toFixed(5)).toBe("1.08694");
    expect(roundToPrecision("150.1234", spec(usdjpy)).toFixed(3)).toBe("150.123");
  });
});
