/**
 * Phase 12 — Advanced research workspace types (spec §2/§7–§13).
 * Pure, deterministic analysis primitives. EVERY as-of function takes an
 * explicit `endIndex` and never reads beyond it — blind replay protection is
 * structural, not a UI convention (§4/§20).
 */
import type { Candle, Timeframe } from "@/lib/backtesting/types";

export type { Candle, Timeframe };

export const RESEARCH_TAGS = [
  "Good setup",
  "Bad setup",
  "Mistake",
  "Missed entry",
  "Liquidity",
  "MSS",
  "FVG",
  "Order Block",
  "News",
  "Psychology",
  "Risk",
  "Review",
] as const;

export const DRAWING_KINDS = [
  "HLINE",
  "VLINE",
  "TRENDLINE",
  "RAY",
  "RECT",
  "ZONE",
  "TEXT",
  "ARROW",
  "FIB_RETRACE",
  "FIB_EXTEND",
  "RR_BOX",
] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];

// ─── Market structure (§7) ───────────────────────────────────────────────────

export interface SwingPointExt {
  index: number;
  time: number;
  price: number;
  kind: "HIGH" | "LOW";
  /** Bar at which the swing became CONFIRMABLE (index + strength). */
  confirmedIndex: number;
  /** HH | HL | LH | LL — visible only once both compared swings are confirmed. */
  label?: "HH" | "HL" | "LH" | "LL";
  labelConfirmedIndex?: number;
}

export type StructureEventKind = "BOS" | "MSS" | "CHOCH";

export interface StructureEventExt {
  index: number;
  confirmedIndex: number;
  kind: StructureEventKind;
  direction: "LONG" | "SHORT"; // direction of the BREAK
  level: number;
  brokenSwingIndex: number;
}

export type MarketRegime = "TREND_UP" | "TREND_DOWN" | "RANGE" | "CONSOLIDATION" | "UNDEFINED";

export interface StructureAnalysis {
  swings: SwingPointExt[];
  events: StructureEventExt[];
  regime: MarketRegime;
  /** Provisional (unconfirmed) swing candidate at the current edge, if any. */
  provisional: { kind: "HIGH" | "LOW"; index: number; price: number } | null;
  config: StructureConfig;
}

export interface StructureConfig {
  /** Fractal strength — bars on each side (sensitivity, §7). */
  strength: number;
  /** Bars of lookback for the regime classifier. */
  regimeLookback: number;
  showLabels: boolean;
}

export const DEFAULT_STRUCTURE_CONFIG: StructureConfig = {
  strength: 2,
  regimeLookback: 60,
  showLabels: true,
};

// ─── Liquidity (§8) ──────────────────────────────────────────────────────────

export type LiquidityPeriod = "DAY" | "WEEK" | "MONTH";

export interface LiquidityLevel {
  key: string; // PDH | PDL | PWH | PWL | PMH | PML | EQH-… | EQL-… | SWING-BUY-… | SWING-SELL-…
  label: string;
  price: number;
  side: "BUY" | "SELL"; // buy-side liquidity sits ABOVE price
  period?: LiquidityPeriod;
  /** Time the level was established (period start or swing confirmation). */
  fromTime: number;
  /** Sweep evidence as-of the analysis index (never future). */
  swept: boolean;
  sweptTime?: number;
}

export interface LiquidityAnalysis {
  levels: LiquidityLevel[];
  sessions: SessionLevelPair[];
  config: LiquidityConfig;
}

export interface SessionLevelPair {
  session: string;
  date: string;
  high: number;
  low: number;
  highSwept: boolean;
  lowSwept: boolean;
}

export interface LiquidityConfig {
  equalTolerancePoints: number;
  /** How many recent sessions/periods to map. */
  lookbackDays: number;
  includeSwingLiquidity: boolean;
  includeEqualLevels: boolean;
  maxLevels: number;
}

export const DEFAULT_LIQUIDITY_CONFIG: LiquidityConfig = {
  equalTolerancePoints: 3,
  lookbackDays: 10,
  includeSwingLiquidity: true,
  includeEqualLevels: true,
  maxLevels: 40,
};

// ─── FVG (§9) ────────────────────────────────────────────────────────────────

export type FvgFillStatus = "UNFILLED" | "PARTIAL" | "FILLED" | "INVALIDATED";

export interface FairValueGapExt {
  index: number; // middle bar of the 3-bar pattern
  formedTime: number;
  direction: "LONG" | "SHORT"; // bullish gap (long bias) or bearish gap
  top: number;
  bottom: number;
  midpoint: number;
  sizePoints: number;
  /** Status AS OF the analysis index — never future (§9 blind rules). */
  status: FvgFillStatus;
  filledRatio: number; // 0..1 — how much of the gap price has traded back into
  firstTouchTime?: number;
  filledTime?: number;
  invalidatedTime?: number;
}

export interface FvgConfig {
  /** Minimum gap size in POINTS (gap top − bottom ÷ pipette). */
  minGapPoints: number;
  /** Fill definition: midpoint touch = FILLED, or full trade-through. */
  fillDefinition: "MIDPOINT_TOUCH" | "FULL_TRADE_THROUGH";
  maxGaps: number;
}

export const DEFAULT_FVG_CONFIG: FvgConfig = {
  minGapPoints: 5,
  fillDefinition: "MIDPOINT_TOUCH",
  maxGaps: 120,
};

// ─── Order blocks (§10) ──────────────────────────────────────────────────────

export type OrderBlockStatus = "ACTIVE" | "MITIGATED" | "INVALIDATED";

export interface OrderBlockExt {
  index: number;
  formedTime: number;
  kind: "BULLISH" | "BEARISH";
  top: number;
  bottom: number;
  /** Detection rule actually applied (documented per block, §10). */
  rule: string;
  /** The structure break that qualified the block (BOS/MSS index + kind). */
  structureEvent?: { index: number; kind: StructureEventKind };
  displacementAtrMultiple: number | null;
  /** AS OF the analysis index (§10 blind rules). */
  status: OrderBlockStatus;
  mitigatedTime?: number;
  invalidatedTime?: number;
  /** A mitigated-then-broken block flips into a breaker (§10, configurable). */
  isBreaker: boolean;
}

export interface OrderBlockConfig {
  strength: number;
  requireDisplacement: boolean;
  /** Impulse size (× ATR) required when requireDisplacement. */
  minDisplacementAtr: number;
  /** Treat mitigated blocks as inactive (hide them) vs keep as breakers. */
  breakerMode: boolean;
  maxBlocks: number;
}

export const DEFAULT_ORDER_BLOCK_CONFIG: OrderBlockConfig = {
  strength: 2,
  requireDisplacement: true,
  minDisplacementAtr: 1.5,
  breakerMode: true,
  maxBlocks: 60,
};

// ─── Dealing range (§11) ─────────────────────────────────────────────────────

export interface DealingRangeAnchor {
  time: number;
  price: number;
  index?: number;
  source: "MANUAL" | "CONFIRMED_SWING";
}

export interface DealingRange {
  high: DealingRangeAnchor;
  low: DealingRangeAnchor;
  equilibrium: number;
  premiumZone: { top: number; bottom: number };
  discountZone: { top: number; bottom: number };
  fibLevels: { ratio: number; price: number }[];
  /** Current close position inside the range (0 = at the low, 1 = at the high). */
  position: number | null;
}

// ─── Sessions (§12) ──────────────────────────────────────────────────────────

export interface SessionConfig {
  name: string;
  /** IANA timezone — DST handled via Intl, never a fixed UTC offset (§12). */
  timezone: string;
  /** Local "HH:MM" in the session timezone. */
  start: string;
  end: string;
  color: string;
  visible: boolean;
}

export const DEFAULT_SESSIONS: SessionConfig[] = [
  {
    name: "Asia",
    timezone: "Asia/Tokyo",
    start: "09:00",
    end: "15:00",
    color: "#8b5cf6",
    visible: true,
  },
  {
    name: "London",
    timezone: "Europe/London",
    start: "08:00",
    end: "16:30",
    color: "#f59e0b",
    visible: true,
  },
  {
    name: "New York",
    timezone: "America/New_York",
    start: "08:00",
    end: "17:00",
    color: "#10b981",
    visible: true,
  },
  {
    name: "London/NY overlap",
    timezone: "Europe/London",
    start: "13:00",
    end: "16:30",
    color: "#38bdf8",
    visible: true,
  },
];

export interface SessionWindow {
  name: string;
  color: string;
  startMs: number;
  endMs: number;
}

export interface SessionStats {
  name: string;
  window: SessionWindow;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  rangePoints: number | null;
  direction: "UP" | "DOWN" | "FLAT" | null;
  /** Close broke the session high/low AFTER the session ended (evidence-later). */
  breakout: "HIGH" | "LOW" | null;
  sweptSessionHigh: boolean;
  sweptSessionLow: boolean;
  volatilityAtrRatio: number | null;
}

// ─── Strategy explanation (§13) ──────────────────────────────────────────────

export interface StrategyConditionReport {
  name: string;
  satisfied: boolean | null; // null = data missing
  detail: string;
}

export interface StrategyExplanation {
  strategyKey: string;
  strategyName: string;
  strategyVersion: string;
  action: string;
  reason: string;
  conditions: StrategyConditionReport[];
  missingData: string[];
  /** Must EQUAL the engine decision — computed by calling the engine itself. */
  decision: { action: string; reason: string; stopLoss?: number; takeProfit?: number };
}

// ─── Aggregation (§6) ────────────────────────────────────────────────────────

export interface AggregationResult {
  candles: Candle[];
  /** Documented method note shown in the UI (§6). */
  method: string;
  droppedPartialBuckets: number;
}

export const TIMEFRAME_FACTOR: Record<Timeframe, number> = {
  M1: 1,
  M5: 5,
  M15: 15,
  M30: 30,
  H1: 60,
  H4: 240,
  D1: 1440,
  W1: 10080,
};
