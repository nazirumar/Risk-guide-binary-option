/**
 * Phase 4 — Forex risk management engine (public surface).
 *
 * Pure, deterministic rule engines: no DB, no React, no live data. Rate and
 * correlation data enter through explicit interfaces (FxRateProvider /
 * CorrelationSeriesInput). Binary Options risk logic lives elsewhere
 * (src/server/lib/risk-check.ts + src/server/lib/risk/) and the two never
 * import each other (structural test enforced).
 */
export * from "./risk-profile";
export * from "./decision";
export * from "./trade-risk";
export * from "./open-risk";
export * from "./daily-loss";
export * from "./drawdown";
export * from "./margin-protection";
export * from "./currency-exposure";
export * from "./correlation";
export * from "./discipline";
