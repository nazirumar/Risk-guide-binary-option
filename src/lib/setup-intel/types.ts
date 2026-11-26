/**
 * Phase 9 — Setup intelligence types (spec §2/§4/§5/§8).
 *
 * Decision-support ONLY: the engine scores EXPLICITLY SUPPLIED evidence with
 * deterministic rules. It never predicts profitability, never fabricates
 * market data (price, candles, structure, liquidity, trend, news, spread,
 * volatility) and never overrides the Phase 4 risk engine.
 *
 * Every piece of evidence carries provenance: where it came from, when it was
 * captured, and whether it is live, cached, historical or manually supplied
 * (§8). Missing critical inputs surface honestly as INSUFFICIENT_DATA.
 */

// ─── Vocabularies ────────────────────────────────────────────────────────────

export const SETUP_CATEGORIES = [
  "HTF_BIAS",
  "STRUCTURE",
  "LIQUIDITY",
  "ENTRY",
  "RISK",
  "RR",
  "NEWS",
  "SESSION",
  "VOLATILITY",
  "CONFLUENCE",
] as const;
export type SetupCategory = (typeof SETUP_CATEGORIES)[number];

export const SETUP_CATEGORY_LABELS: Record<SetupCategory, string> = {
  HTF_BIAS: "Higher-timeframe bias",
  STRUCTURE: "Market structure",
  LIQUIDITY: "Liquidity context",
  ENTRY: "Entry quality",
  RISK: "Risk quality",
  RR: "Reward-to-risk",
  NEWS: "Economic news exposure",
  SESSION: "Session context",
  VOLATILITY: "Volatility suitability",
  CONFLUENCE: "Confluence",
};

export const STRATEGY_TYPES = [
  "ICT",
  "SMC",
  "TREND_FOLLOWING",
  "BREAKOUT",
  "REVERSAL",
  "RANGE_TRADING",
  "CUSTOM",
] as const;
export type StrategyType = (typeof STRATEGY_TYPES)[number];

/** Category evaluation status (§4). */
export const EVIDENCE_STATUSES = [
  "STRONG",
  "MODERATE",
  "WEAK",
  "NEUTRAL",
  "MISSING",
  "CONFLICTED",
] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

/** Data provenance (§8). */
export const DATA_SOURCES = ["MT5", "USER", "CALENDAR", "RISK_ENGINE", "HISTORICAL"] as const;
export type DataSource = (typeof DATA_SOURCES)[number];

export interface DataProvenance {
  source: DataSource;
  /** ISO instant the data was captured/supplied. */
  capturedAt: string;
  /** Timeframe of the observation, when meaningful ("H4", "D1", "M15"). */
  timeframe?: string;
  /** Explicit supply mode — never inferred. */
  mode: "live" | "cached" | "historical" | "manual";
}

// ─── Evidence inputs (ALL optional except the trade skeleton) ────────────────

export type MarketRegime =
  "TREND" | "RANGE" | "CONSOLIDATION" | "VOLATILE" | "TRANSITION" | "UNKNOWN";
export type DirectionalBias = "BULLISH" | "BEARISH" | "NEUTRAL";

/** Structural events the USER reports observing (never inferred by us). */
export type StructureEventType = "HH" | "HL" | "LH" | "LL" | "BOS" | "MSS" | "CHOCH";
export interface StructureEventInput {
  type: StructureEventType;
  /** Direction the event implies for continuation/shift. */
  direction: DirectionalBias;
  /** ISO timestamp of the event on its timeframe. */
  occurredAt: string;
  provenance: DataProvenance;
}

export type LiquidityEventType =
  | "SWEEP"
  | "SWEEP_CONFIRMED"
  | "EQUAL_HIGHS"
  | "EQUAL_LOWS"
  | "PREV_DAY_HIGH_TEST"
  | "PREV_DAY_LOW_TEST"
  | "PREV_WEEK_HIGH_TEST"
  | "PREV_WEEK_LOW_TEST"
  | "LIQUIDITY_TARGET_NEAR";
export interface LiquidityEventInput {
  type: LiquidityEventType;
  direction: DirectionalBias;
  /** Price level of the liquidity reference when known. */
  priceLevel?: string;
  occurredAt?: string;
  provenance: DataProvenance;
}

/** Optional confluence objects compatible with ICT/SMC profiles (§6). */
export type ConfirmationType =
  | "FVG"
  | "ORDER_BLOCK"
  | "BREAKER_BLOCK"
  | "PREMIUM_ZONE"
  | "DISCOUNT_ZONE"
  | "SESSION_TIMING"
  | "HTF_ALIGNMENT"
  | "SIGNAL_CONFIRMATION";
export interface ConfirmationInput {
  type: ConfirmationType;
  direction: DirectionalBias;
  note?: string;
  provenance: DataProvenance;
}

/** The full evaluation input (§9 steps 1–8). */
export interface SetupEvaluationInput {
  symbol: string;
  direction: "LONG" | "SHORT";
  /** Plain decimal strings (§14 — no floats). */
  entryPrice: string;
  stopLossPrice: string;
  /** One or more take-profit levels; the NEAREST is scored for RR. */
  targetPrices: string[];
  /** User's planned evaluation/entry moment (ISO); defaults to "now". */
  plannedEntryTime?: string;
  timeframe?: string;

  marketContext?: { regime: MarketRegime; provenance: DataProvenance };
  htfBias?: { direction: DirectionalBias; timeframe: string; provenance: DataProvenance };
  structure?: {
    events: StructureEventInput[];
    alignment?: "ALIGNED" | "CONFLICTED" | "UNKNOWN";
    provenance: DataProvenance;
  };
  liquidity?: { events: LiquidityEventInput[]; provenance: DataProvenance };
  confirmations?: ConfirmationInput[];
  session?: {
    name: "ASIA" | "LONDON" | "NEW_YORK" | "SYDNEY" | "OFF_HOURS" | "UNKNOWN";
    provenance: DataProvenance;
  };
  volatility?: {
    atrValue?: string;
    atrTimeframe?: string;
    spreadPips?: string;
    provenance: DataProvenance;
  };
  /** Optional explicit price context for premium/discent judgement (§3D). */
  rangeContext?: {
    swingHigh?: string;
    swingLow?: string;
    provenance: DataProvenance;
  };
}

// ─── Outputs (§4/§5) ─────────────────────────────────────────────────────────

export type EvidenceItem = {
  code: string;
  message: string;
  direction?: DirectionalBias;
  provenance?: DataProvenance;
};

export interface CategoryScore {
  category: SetupCategory;
  score: number;
  max: number;
  weight: number;
  status: EvidenceStatus;
  evidence: EvidenceItem[];
  missing: string[];
  contradictions: string[];
  explanation: string;
}

export interface SetupOutcomeReason {
  code: string;
  message: string;
  severity: "INFO" | "WARN" | "CRITICAL";
}

export interface ConfluenceReport {
  supporting: EvidenceItem[];
  conflicting: {
    code: string;
    message: string;
    severity: "INFO" | "WARN" | "CRITICAL";
    explanation: string;
  }[];
  correlated: { codes: string[]; rule: string; message: string }[];
  duplicates: { codes: string[]; message: string }[];
  missingConfirmations: string[];
}

export const SETUP_OUTCOMES = [
  "TRADE_CANDIDATE",
  "TRADE_CANDIDATE_WITH_WARNINGS",
  "NO_TRADE",
  "INSUFFICIENT_DATA",
] as const;
export type SetupOutcome = (typeof SETUP_OUTCOMES)[number];

export const SETUP_CLASSIFICATIONS = [
  "EXCELLENT",
  "STRONG",
  "MODERATE",
  "WEAK",
  "INVALID",
  "INSUFFICIENT_DATA",
] as const;
export type SetupClassification = (typeof SETUP_CLASSIFICATIONS)[number];

export interface DataQualityReport {
  status: "FRESH" | "STALE" | "MIXED_SOURCES" | "MANUAL_ONLY" | "INSUFFICIENT";
  sources: {
    source: DataSource;
    provenance: DataProvenance;
    ageMinutes: number | null;
    fresh: boolean;
  }[];
  missingFields: string[];
  staleFields: string[];
  explanation: string;
  /** True when the quality blocks evaluation entirely (§8). */
  blocksEvaluation: boolean;
}

/** The complete deterministic evaluation result. */
export interface SetupEvaluationResult {
  symbol: string;
  direction: "LONG" | "SHORT";
  evaluatedAt: string;
  engineVersion: string;
  categories: CategoryScore[];
  overallScore: number;
  overallMax: number;
  weightedPercent: number;
  classification: SetupClassification;
  outcome: SetupOutcome;
  outcomeReasons: SetupOutcomeReason[];
  confluence: ConfluenceReport;
  dataQuality: DataQualityReport;
  riskSummary: {
    included: boolean;
    outcome?: string;
    severity?: string;
    reasonCodes?: string[];
    plannedRiskPercent?: number | null;
    positionSizeLots?: string | null;
    plannedRewardRatio?: number | null;
    remainingDailyRiskPercent?: number | null;
    marginUtilizationPercent?: number | null;
  };
  newsSummary: {
    included: boolean;
    outcome?: string;
    blackoutStatus?: string;
    nextRelevantEvent?: string | null;
  };
  disclosure: string;
}
