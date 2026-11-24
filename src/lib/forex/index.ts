/**
 * Phase 3 — Forex calculation engine (public surface).
 *
 * Pure domain calculations: no DB access, no React, no live market data.
 * Exchange rates enter exclusively through the FxRateProvider interface.
 * Reusable by API routes, server actions, dashboards and a future MT5
 * integration (docs/forex/PHASE_3_IMPLEMENTATION_REPORT.md §architecture).
 *
 * Deliberately SEPARATE from the Binary Options engine (src/lib/calc/*):
 * forex lot/pip/margin logic never enters binary services, and binary
 * payout logic never enters here.
 */
export * from "./instrument-spec";
export * from "./fx-rates";
export * from "./pip";
export * from "./pip-value";
export * from "./position-sizing";
export * from "./sl-tp";
export * from "./margin";
export * from "./pnl";
