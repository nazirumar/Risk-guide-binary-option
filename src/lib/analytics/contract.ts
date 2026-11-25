/**
 * Phase 2 — Analytics CONTRACT (market-specific providers + unified reporting).
 *
 * Design (docs/architecture/ANALYTICS_CONTRACT.md):
 *   - Each market implements `MarketAnalyticsProvider` with its OWN metric
 *     family. Binary reports payout statistics; forex reports price/P&L
 *     statistics. Raw forex pip values are NEVER combined with binary payout
 *     figures — the union happens only on market-blind money (net P/L) and
 *     trade counts, and ALWAYS per currency.
 *   - Currency discipline: every report carries its account currency, and
 *     `combineReports` groups capital by currency without any implicit
 *     conversion. No FX-rate conversion exists yet (Phase 1 gap #4); mixing
 *     currencies silently would be a correctness bug, so the combined report
 *     flags `mixedCurrencies` instead.
 *
 * Pure module — no DB imports.
 */
import { z } from "zod";
import type { MarketKey } from "@/lib/markets/registry";

// ─── Binary metric family (payout statistics) ────────────────────────────────

export interface BinaryAnalyticsMetrics {
  /** Closed trades the metrics were computed from (OPEN excluded). */
  sampleSize: number;
  winRate: number;
  lossRate: number;
  tieRate: number;
  /** Mean payout fraction (0.85 = 85%). */
  averagePayout: number;
  breakEvenWinRate: number;
  /** Account currency. */
  expectancyPerTrade: number;
  /** Stake-relative expectancy (R-style, binary convention). */
  expectancyInR: number;
  profitFactor: number | null;
  netPL: number;
  totalStaked: number;
  longestWinStreak: number;
  longestLossStreak: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
}

// ─── Forex metric family (price/P&L statistics) ──────────────────────────────

export interface ForexAnalyticsMetrics {
  /** Closed forex positions used for realized-P/L metrics. */
  sampleSize: number;
  /** Still-open positions (reported, excluded from realized metrics). */
  openPositions: number;
  netPL: number;
  totalLots: number;
  /** Mean R-multiple over closed positions that have one. */
  averageR: number | null;
  averagePips: number | null;
  totalPips: number | null;
  expectancyPerTrade: number;
  profitFactor: number | null;
  maxDrawdown: number;
  maxDrawdownPercent: number;
}

// ─── Report + combined shapes ────────────────────────────────────────────────

export interface AnalyticsReport<TMetrics> {
  market: MarketKey;
  /** Account currency ALL monetary metrics are denominated in. */
  currency: string;
  /** Accounts whose trades went into this report. */
  accountIds: string[];
  metrics: TMetrics;
}

/** One currency bucket of the combined report — capital is summed ONLY here. */
export interface CurrencyBucket {
  currency: string;
  netPL: number;
  trades: number;
  markets: MarketKey[];
}

export interface CombinedAnalytics {
  /** Per-currency buckets; NEVER summed across currencies. */
  byCurrency: CurrencyBucket[];
  /** True when more than one currency is present — nothing was converted. */
  mixedCurrencies: boolean;
  totalTrades: number;
  markets: MarketKey[];
}

// ─── Provider interface ──────────────────────────────────────────────────────

export interface MarketAnalyticsProvider<TInput, TMetrics> {
  readonly market: MarketKey;
  compute(input: TInput[], currency: string, accountIds?: string[]): AnalyticsReport<TMetrics>;
}

// ─── Zod validation of metric payloads ───────────────────────────────────────

const finite = z.number().refine((v) => Number.isFinite(v), "Must be a finite number");
const finiteOrNull = finite.nullable();

export const binaryMetricsSchema = z.object({
  sampleSize: z.number().int().nonnegative(),
  winRate: finite,
  lossRate: finite,
  tieRate: finite,
  averagePayout: finite,
  breakEvenWinRate: finite,
  expectancyPerTrade: finite,
  expectancyInR: finite,
  profitFactor: finiteOrNull,
  netPL: finite,
  totalStaked: finite,
  longestWinStreak: z.number().int().nonnegative(),
  longestLossStreak: z.number().int().nonnegative(),
  maxDrawdown: finite,
  maxDrawdownPercent: finite,
});

export const forexMetricsSchema = z.object({
  sampleSize: z.number().int().nonnegative(),
  openPositions: z.number().int().nonnegative(),
  netPL: finite,
  totalLots: finite,
  averageR: finiteOrNull,
  averagePips: finiteOrNull,
  totalPips: finiteOrNull,
  expectancyPerTrade: finite,
  profitFactor: finiteOrNull,
  maxDrawdown: finite,
  maxDrawdownPercent: finite,
});

export const combinedAnalyticsSchema = z.object({
  byCurrency: z.array(
    z.object({
      currency: z.string().length(3),
      netPL: finite,
      trades: z.number().int().nonnegative(),
      markets: z.array(z.enum(["BINARY_OPTIONS", "FOREX"])),
    }),
  ),
  mixedCurrencies: z.boolean(),
  totalTrades: z.number().int().nonnegative(),
  markets: z.array(z.enum(["BINARY_OPTIONS", "FOREX"])),
});
