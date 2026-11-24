/**
 * Phase 5 — Forex journal pure engines (public surface).
 * Lifecycle math (partial closes) is append-only and validated. Analytics
 * engines live in `src/lib/forex-analytics/` (same determinism contract).
 */
export * from "./lifecycle";
