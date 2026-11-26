/**
 * Phase 11 — Backtesting types & configuration schemas (spec §3/§6/§7).
 *
 * The engine is PURE and DETERMINISTIC: same candles + same config → identical
 * results. All financial decisions happen server-side; the client never sends
 * metrics. Risk configuration is backtest-ISOLATED from live settings (§10).
 */
import { z } from "zod";

export const TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/** Minutes per timeframe candle (W1 = 7200). */
export const TIMEFRAME_MINUTES: Record<Timeframe, number> = {
  M1: 1,
  M5: 5,
  M15: 15,
  M30: 30,
  H1: 60,
  H4: 240,
  D1: 1440,
  W1: 10080,
};

export const DATASET_SOURCES = ["MT5_SYNC", "CSV_IMPORT"] as const;
export type DatasetSource = (typeof DATASET_SOURCES)[number];

/** Uniform candle shape used across the engine (UTC epoch ms). */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume?: number | null;
  realVolume?: number | null;
  /** Broker spread in POINTS at candle time (may be absent — §8E). */
  spread?: number | null;
}

// ─── Configuration (§6) ──────────────────────────────────────────────────────

export const SLIPPAGE_MODELS = [
  "NONE",
  "FIXED_PIPS",
  "PERCENT",
  "SPREAD_AWARE",
  "VOLATILITY_ATR",
] as const;
export const SPREAD_MODELS = ["FIXED", "HISTORICAL", "VARIABLE_ATR"] as const;
export const COMMISSION_MODELS = [
  "NONE",
  "PER_LOT_ROUND_TRIP",
  "PER_SIDE_PER_LOT",
  "PERCENT_NOTIONAL",
] as const;
export const SIZING_METHODS = [
  "FIXED_LOT",
  "FIXED_CASH",
  "PERCENT_BALANCE",
  "PERCENT_EQUITY",
] as const;

export const backtestConfigSchema = z.object({
  market: z.object({
    symbol: z.string().min(2).max(30),
    timeframe: z.enum(TIMEFRAMES),
    datasetId: z.string().cuid(),
    /** Inclusive ISO dates; validated against dataset coverage server-side. */
    startDate: z.string(),
    endDate: z.string(),
  }),
  account: z.object({
    startingBalance: z.number().min(1).max(100_000_000),
    currency: z.string().min(3).max(3),
    /** Leverage assumption for margin checks (0 = no margin checks). */
    leverage: z.number().min(0).max(1000).default(100),
    /** Base risk-per-trade used by sizing (per-trade % overrides per entry when set). */
    riskPercentPerTrade: z.number().min(0).max(100).default(1),
  }),
  strategy: z.object({
    key: z.string().min(2).max(60),
    version: z.string().min(1).max(20),
    /** Strategy-specific parameters (validated against the strategy schema). */
    params: z.record(z.string(), z.unknown()).default({}),
    /** Long, Short, or Both. */
    direction: z.enum(["LONG", "SHORT", "BOTH"]).default("BOTH"),
  }),
  execution: z.object({
    spreadModel: z.enum(SPREAD_MODELS).default("FIXED"),
    /** Points for FIXED; used as fallback when historical spread is missing. */
    fixedSpreadPoints: z.number().min(0).max(1000).default(10),
    slippageModel: z.enum(SLIPPAGE_MODELS).default("FIXED_PIPS"),
    slippageValue: z.number().min(0).max(100).default(0.5),
    commissionModel: z.enum(COMMISSION_MODELS).default("PER_LOT_ROUND_TRIP"),
    /** Account currency per lot (or % of notional for PERCENT_NOTIONAL). */
    commissionValue: z.number().min(0).max(1000).default(7),
    /** Annualized financing per side, % — configurable approximation (§8G). */
    swapLongAnnualPercent: z.number().min(-100).max(100).default(0),
    swapShortAnnualPercent: z.number().min(-100).max(100).default(0),
  }),
  risk: z.object({
    sizingMethod: z.enum(SIZING_METHODS).default("PERCENT_BALANCE"),
    /** FIXED_LOT volume, or FIXED_CASH amount; percentages come from riskPercentPerTrade. */
    sizingValue: z.number().min(0).max(1000).default(0.01),
    /** Max open risk across concurrent positions, % of equity (0 = uncapped). */
    maxOpenRiskPercent: z.number().min(0).max(100).default(6),
    /** Daily loss limit, % of day-start equity — trading halts for the day (0 = off). */
    maxDailyLossPercent: z.number().min(0).max(100).default(5),
    /** Max drawdown from peak equity — simulation halts entirely (0 = off). */
    maxDrawdownPercent: z.number().min(0).max(100).default(25),
    maxConcurrentPositions: z.number().int().min(1).max(50).default(3),
    maxTradesPerDay: z.number().int().min(1).max(500).default(20),
    /** Pause entries after N consecutive losses (0 = off). */
    maxConsecutiveLosses: z.number().int().min(0).max(100).default(0),
    /** Margin-utilization cap, % (0 = no margin gate). */
    maxMarginUtilizationPercent: z.number().min(0).max(100).default(80),
    /** Currency exposure cap as % of equity notional (0 = off). */
    maxExposurePercent: z.number().min(0).max(10000).default(0),
  }),
  filters: z.object({
    /** UTC session window; empty strings = 24h. */
    sessionStartUtc: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .or(z.literal(""))
      .default(""),
    sessionEndUtc: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .or(z.literal(""))
      .default(""),
    /** Empty array = all weekdays (0=Sun … 6=Sat). */
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    /** Skip entries within N minutes of HIGH-impact events (0 = off, §10). */
    newsBlackoutMinutes: z.number().int().min(0).max(1440).default(0),
    /** ATR-based volatility gate: skip entries when ATR% outside the band (nulls = off). */
    minAtrPercent: z.number().min(0).max(100).nullable().default(null),
    maxAtrPercent: z.number().min(0).max(100).nullable().default(null),
  }),
});

export type BacktestConfig = z.output<typeof backtestConfigSchema>;

// ─── Strategy interface (§7) ─────────────────────────────────────────────────

export type StrategyAction =
  "NO_ACTION" | "ENTER_LONG" | "ENTER_SHORT" | "EXIT" | "REDUCE_POSITION";

export interface StrategyDecision {
  action: StrategyAction;
  reason: string;
  /** Proposed protective levels on ENTRY (validated by the simulator). */
  stopLoss?: number;
  takeProfit?: number;
  /** Fraction (0,1) to close for REDUCE_POSITION. */
  reduceFraction?: number;
  /** Setup tag for breakdown analytics (§12). */
  setupTag?: string;
}

/** Precomputed indicator arrays (index-aligned with the candle array). */
export type IndicatorSet = Record<string, (number | null)[]>;

/** What a strategy sees: ONLY candles up to and including the current index. */
export interface StrategyContext {
  candles: Candle[];
  index: number;
  indicators: IndicatorSet;
  account: { balance: number; equity: number };
  openPositions: SimPositionView[];
  /** Instrument spec summary the strategy may use (pip size etc.). */
  instrument: { symbol: string; pipSize: number };
  params: Record<string, unknown>;
}

export interface SimPositionView {
  ticket: string;
  direction: "LONG" | "SHORT";
  volumeLots: number;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  floatingPnl: number;
  openTime: number;
}

export interface StrategyDefinition {
  key: string;
  name: string;
  description: string;
  version: string;
  /** Zod schema for strategy params. */
  paramsSchema: z.ZodTypeAny;
  /** Indicator names this strategy needs (precomputed once per run). */
  indicators: string[];
  defaultParams: Record<string, unknown>;
  decide(ctx: StrategyContext): StrategyDecision;
}

// ─── Simulation internals ────────────────────────────────────────────────────

export interface SimPosition {
  ticket: string;
  direction: "LONG" | "SHORT";
  volumeLots: number;
  entryPrice: number;
  /** Ask/bid-adjusted fill price actually used (spread + slippage applied). */
  entryFillPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  initialRiskAmount: number;
  openTime: number;
  openBarIndex: number;
  commissionCharged: number;
  swapAccumulated: number;
  spreadCostAccumulated: number;
  slippageCostAccumulated: number;
  realizedPnl: number;
  partialExits: number;
  entryReason: string;
  setupTag?: string;
  /** R-multiple at the LATEST partial exit (for analytics of partial closes). */
  lastPartialR?: number;
}

export interface SimTradeRecord {
  seq: number;
  ticket: string;
  direction: "LONG" | "SHORT";
  volumeLots: number;
  entryTime: number;
  entryPrice: number;
  exitTime: number | null;
  exitPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number; // realized net after costs
  grossProfit: number;
  commission: number;
  swap: number;
  spreadCost: number;
  slippageCost: number;
  rMultiple: number | null;
  status: "OPEN" | "CLOSED";
  entryReason: string;
  exitReason: string | null;
  partialExits: number;
  durationMs: number | null;
  setupTag?: string;
}

export interface EquityPoint {
  time: number;
  equity: number;
  balance: number;
  drawdownPercent: number;
}

export interface SkipRecord {
  time: number;
  reason: string;
  detail?: string;
}

export interface BacktestWarning {
  code: string;
  message: string;
}

export interface BacktestAssumptions {
  spreadAssumption: string;
  slippageAssumption: string;
  commissionFormula: string;
  swapAssumption: string;
  fillPolicy: string;
  intrabarPolicy: string;
  sizingPolicy: string;
}

export interface SimulationOutput {
  trades: SimTradeRecord[];
  equityCurve: EquityPoint[];
  skipped: SkipRecord[];
  warnings: BacktestWarning[];
  assumptions: BacktestAssumptions;
  haltedReason: string | null;
  finalBalance: number;
  finalEquity: number;
  finalFloatingPnl: number;
  openPositionsAtEnd: SimTradeRecord[];
  ambiguousSlTpCount: number;
  barsProcessed: number;
  peakEquity: number;
  maxDrawdownPercent: number;
}
