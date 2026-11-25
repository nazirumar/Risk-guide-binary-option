/**
 * Phase 3 — shared test fixtures for the forex calculation engine.
 *
 * All expected values in these suites were computed INDEPENDENTLY (Python
 * decimal, 28-digit precision) and hand-checked against the formulas in
 * docs/forex/*.md — the tests validate the engine, not itself.
 */
import { createStaticRateProvider, type FxRateProvider } from "@/lib/forex";

/** Static reference rates (same shape as the server's reference table). */
export const TEST_RATES = [
  {
    from: "EUR",
    to: "USD",
    rate: "1.0850",
    source: "TEST",
    estimated: false,
    asOf: "2026-11-24T11:58:00.000Z",
  },
  {
    from: "GBP",
    to: "USD",
    rate: "1.2700",
    source: "TEST",
    estimated: false,
    asOf: "2026-11-24T11:58:00.000Z",
  },
  {
    from: "USD",
    to: "JPY",
    rate: "150.000",
    source: "TEST",
    estimated: false,
    asOf: "2026-11-24T11:58:00.000Z",
  },
  {
    from: "AUD",
    to: "USD",
    rate: "0.6550",
    source: "TEST",
    estimated: false,
    asOf: "2026-11-24T11:58:00.000Z",
  },
  {
    from: "USD",
    to: "CAD",
    rate: "1.3600",
    source: "TEST",
    estimated: false,
    asOf: "2026-11-24T11:58:00.000Z",
  },
  {
    from: "USD",
    to: "CHF",
    rate: "0.8800",
    source: "TEST",
    estimated: false,
    asOf: "2026-11-24T11:58:00.000Z",
  },
];

export function testRateProvider(): FxRateProvider {
  return createStaticRateProvider(TEST_RATES);
}

/** Fixed "now" for deterministic staleness tests. */
export const TEST_NOW = new Date("2026-11-24T12:00:00.000Z");
export const RATE_OPTIONS = { now: TEST_NOW, maxAgeMs: 15 * 60 * 1000 };
