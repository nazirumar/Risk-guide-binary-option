/**
 * Phase 17 — Forex Market Scanner shared contract.
 *
 * Pure, deterministic decision-support types. This module is browser-safe:
 * no Prisma, no runtime imports, no provider access. Every evaluation carries
 * provenance and NEVER claims a probability of success or a guaranteed trade.
 */
import type { Timeframe } from "@/lib/market-data/timeframes";

export type ScannerDirection = "LONG" | "SHORT" | "NEUTRAL";

export const SCANNER_EVIDENCE_CATEGORIES = [
  "DATA",
  "HTF_BIAS",
  "STRUCTURE",
  "LIQUIDITY",
  "ENTRY",
  "RR",
  "SESSION",
  "NEWS",
  "VOLATILITY",
  "CONFLUENCE",
  "STRATEGY",
  "RISK",
] as const;
export type ScannerEvidenceCategory = (typeof SCANNER_EVIDENCE_CATEGORIES)[number];

export const SCANNER_EVIDENCE_STATUSES = [
  "PASS",
  "FAIL",
  "PENDING",
  "MISSING",
  "CONFLICT",
] as const;
export type ScannerEvidenceStatus = (typeof SCANNER_EVIDENCE_STATUSES)[number];

export type ScannerQuality =
  "EXCELLENT" | "STRONG" | "MODERATE" | "WEAK" | "INVALID" | "INSUFFICIENT_DATA";

export type ScannerDecision =
  | "TRADE_CANDIDATE"
  | "TRADE_CANDIDATE_WITH_WARNINGS"
  | "WATCH"
  | "NO_TRADE"
  | "BLOCKED"
  | "INSUFFICIENT_DATA";

export const SCANNER_STATUSES = [
  "DETECTED",
  "FORMING",
  "WAITING_FOR_CONFIRMATION",
  "READY",
  "ALERTED",
  "VIEWED",
  "PINNED",
  "EXPIRED",
  "INVALIDATED",
  "DISMISSED",
  "BLOCKED",
  "INSUFFICIENT_DATA",
] as const;
export type ScannerStatus = (typeof SCANNER_STATUSES)[number];

export type ScannerLifecycleEvent =
  | "SETUP_DETECTED"
  | "ENTRY_CONFIRMED"
  | "CONFIRMATION_PENDING"
  | "RISK_BLOCKED"
  | "NEWS_BLOCKED"
  | "DATA_STALE"
  | "DATA_RECOVERED"
  | "INVALIDATED"
  | "EXPIRED"
  | "VIEWED"
  | "PINNED"
  | "UNPINNED"
  | "DISMISSED"
  | "ALERT_SENT"
  | "RE_EVALUATED";

export const SCANNER_JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
] as const;
export type ScannerJobStatus = (typeof SCANNER_JOB_STATUSES)[number];

export const SCANNER_ALERT_KINDS = [
  "HIGH_QUALITY_CANDIDATE",
  "CANDIDATE_READY",
  "SETUP_INVALIDATED",
  "CANDIDATE_EXPIRED",
  "LIQUIDITY_SWEEP",
  "MSS_CONFIRMED",
  "FVG_RETEST",
  "NEWS_BLACKOUT",
  "DATA_STALE",
  "RISK_BLOCKED",
  "PROVIDER_DISCONNECTED",
] as const;
export type ScannerAlertKind = (typeof SCANNER_ALERT_KINDS)[number];

export interface ScannerEvidence {
  category: ScannerEvidenceCategory;
  code: string;
  label: string;
  status: ScannerEvidenceStatus;
  detail?: string;
  /** Relative contribution, 0..1. Correlated evidence is de-duplicated. */
  weight?: number;
  source: string;
  timeframe?: string;
  observedAt: string;
  level?: number;
  timestamp?: number;
  /** True when this evidence is a hard requirement of the chosen strategy. */
  required?: boolean;
}

export interface ScannerScoreComponent {
  category: ScannerEvidenceCategory;
  raw: number;
  weight: number;
  weighted: number;
  status: ScannerEvidenceStatus;
  codes: string[];
}

export interface ScannerScoreResult {
  /** 0..100. Not a probability of winning. */
  score: number;
  quality: ScannerQuality;
  decision: ScannerDecision;
  components: ScannerScoreComponent[];
  conflicts: string[];
  missing: string[];
  hardBlocks: string[];
  warnings: string[];
  /** Evidence codes counted once after correlated-evidence de-duplication. */
  countedEvidenceCodes: string[];
  excludedDuplicateCodes: string[];
}

export interface ScannerDataStatus {
  symbol: string;
  timeframe: string;
  provider: string;
  freshness: string;
  quality: string | null;
  completeCandle: boolean | null;
  stalenessWarning: string | null;
  newestCandleAt: string | null;
  candles: number;
  /** false for STALE/DISCONNECTED/INVALID/incomplete — never silently usable. */
  usable: boolean;
  reason?: string;
}

export interface ScannerTimeframeAlignment {
  timeframe: Timeframe | string;
  analysis: string;
  status: "SUPPORTIVE" | "CONFIRMED" | "WAITING" | "CONFLICT" | "NOT_EVALUATED";
  detail?: string;
}

export interface ScannerTradePlan {
  entryZone: { low: number; high: number } | null;
  entryTrigger: string | null;
  stopLoss: number | null;
  takeProfits: number[];
  rr: number | null;
  positionSizeEstimate: string | null;
  riskPercent: string | null;
  assumptions: string[];
}

export interface ScannerNewsResult {
  outcome: "ALLOW" | "ALLOW_WITH_WARNING" | "BLOCK" | "INSUFFICIENT_DATA";
  blackoutStatus: "ACTIVE" | "APPROACHING" | "NONE" | "UNAVAILABLE";
  reasons: Array<{ code: string; message: string; eventName?: string; minutesDelta?: number }>;
  relevantEvents: Array<{
    eventName: string;
    currency: string;
    impact: string;
    scheduledAt: string;
  }>;
  dataStatus: "AVAILABLE" | "UNAVAILABLE" | "STALE";
}

export interface ScannerRiskResult {
  outcome: "ALLOW" | "ALLOW_WITH_WARNING" | "BLOCK" | "INSUFFICIENT_DATA";
  reasonCodes: string[];
  warnings: Array<{ code: string; message: string }>;
  violatedRules: Array<{ code: string; message: string; action: "WARN" | "BLOCK" }>;
  accountId: string | null;
  assumptions: string[];
}

export interface ScannerStrategyResult {
  strategyId: string | null;
  strategyVersion: string;
  profile: string;
  passed: boolean;
  requiredConditionsPassed: number;
  requiredConditionsFailed: number;
  conditionResults: Array<{
    id: string;
    scope: string;
    result: "PASS" | "FAIL" | "NO_DATA";
    text: string;
    required: boolean;
  }>;
  explanation: string | null;
  /** Immutable definition snapshot hash — never re-read a mutable strategy. */
  definitionHash: string;
}

export interface ScannerSetupIdentity {
  /** Owning user is part of identity so dedupe keys never collide across accounts. */
  userId?: string;
  symbol: string;
  strategyId: string;
  strategyVersion: string;
  direction: ScannerDirection;
  timeframe: string;
  setupKind: string;
  anchorTime: number;
}

export interface ScannerEvaluationInput {
  symbol: string;
  evaluatedAt: string;
  timezone: string;
  session: string;
  timeframes: string[];
  strategy: ScannerStrategyResult;
  data: ScannerDataStatus[];
  evidence: ScannerEvidence[];
  alignment: ScannerTimeframeAlignment[];
  news: ScannerNewsResult;
  risk: ScannerRiskResult;
  plan: ScannerTradePlan | null;
  config: ScannerScoringConfig;
  identity: ScannerSetupIdentity;
  strategyRequiredConditionIds: string[];
}

export interface ScannerScoringConfig {
  /** 0..100 weights per evidence category. */
  weights: Record<ScannerEvidenceCategory, number>;
  minScore: number;
  excellentScore: number;
  strongScore: number;
  moderateScore: number;
  weakScore: number;
  requireHtfAlignment: boolean;
  requireStructureConfirmation: boolean;
  requireRiskAllow: boolean;
  treatMissingNewsAsBlock: boolean;
}

export interface ScannerRankingConfig {
  weights: Partial<Record<ScannerEvidenceCategory, number>>;
  correlationGroupBonusPenalty: number;
  maxConcentrationPerGroup: number;
}

export interface ScannerRankedCandidate {
  id: string;
  rank: number;
  score: number;
  rankScore: number;
  reasons: string[];
  conflicts: string[];
  missing: string[];
  riskStatus: string;
  dataStatus: string;
  concentrationGroup: string;
  concentrationWarning: boolean;
}

export interface ScannerCandidateSnapshot {
  id: string;
  symbol: string;
  direction: ScannerDirection;
  strategyId: string;
  strategyVersion: string;
  timeframe: string;
  status: ScannerStatus;
  score: number;
  quality: ScannerQuality;
  decision: ScannerDecision;
  dedupeKey: string;
  setupIdentity: string;
  lastEvaluatedAt: string;
  riskStatus: string;
  dataStatus: string;
  concentrationGroup?: string;
}

// ─── API/UI DTOs (serialized strings only — no Decimal/Date across the boundary) ──

export interface ScannerWatchlistDTO {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  settings: Record<string, unknown>;
  instruments: Array<{
    id: string;
    symbol: string;
    pinned: boolean;
    enabled: boolean;
    position: number;
    strategies: string[];
    timeframes: string[];
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface ScannerJobDTO {
  id: string;
  kind: string;
  status: ScannerJobStatus;
  dedupeKey: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  attempts: number;
}

export interface ScannerAlertDTO {
  id: string;
  candidateId: string | null;
  symbol: string | null;
  kind: ScannerAlertKind | string;
  channel: string;
  status: string;
  payload: Record<string, unknown>;
  createdAt: string;
  sentAt: string | null;
}

export interface ScannerCandidateDTO {
  id: string;
  symbol: string;
  direction: ScannerDirection;
  strategyId: string;
  strategyVersion: string;
  timeframe: string;
  status: ScannerStatus;
  score: number;
  quality: ScannerQuality;
  decision: ScannerDecision;
  summary: string;
  riskStatus: string | null;
  newsRisk: string | null;
  session: string | null;
  dataStatus: ScannerDataStatus[];
  entryZone: { low: number; high: number } | null;
  stopLoss: string | null;
  takeProfits: string[];
  rr: string | null;
  pinned: boolean;
  dismissed: boolean;
  reviewedAt: string | null;
  lastEvaluatedAt: string;
  expiresAt: string | null;
  concentrationGroup: string;
  rank?: number;
}

export interface ScannerCandidateDetail extends ScannerCandidateDTO {
  evidence: ScannerEvidence[];
  alignment: ScannerTimeframeAlignment[];
  plan: ScannerTradePlan | null;
  lifecycle: Array<{
    fromStatus: string;
    toStatus: string;
    reason: string;
    createdAt: string;
  }>;
  evaluations: Array<{
    id: string;
    evaluatedAt: string;
    score: number;
    quality: string;
    decision: string;
    strategyResult: ScannerStrategyResult;
    newsResult: ScannerNewsResult;
    riskResult: ScannerRiskResult;
  }>;
  outcome: { kind: string; result: string | null; pnl: string | null; note: string | null } | null;
}

export interface ScannerAnalyticsDTO {
  totalCandidates: number;
  byDecision: Record<string, number>;
  byQuality: Record<string, number>;
  bySymbol: Array<{ symbol: string; count: number; averageScore: number }>;
  byDirection: Record<string, number>;
  daily: Array<{ date: string; detected: number; ready: number; blocked: number }>;
  alertsSent: number;
  dataIntegrityWarnings: number;
  lookaheadChecksPassed: number;
}

export interface ScannerDashboardData {
  config: Record<string, unknown>;
  watchlists: ScannerWatchlistDTO[];
  latestCandidates: ScannerCandidateDTO[];
  rankedCandidates: ScannerRankedCandidate[];
  alerts: ScannerAlertDTO[];
  jobs: ScannerJobDTO[];
  analytics: ScannerAnalyticsDTO;
  engineVersion: string;
}

export interface ScannerWatchlistInput {
  name: string;
  description?: string | null;
  enabled?: boolean;
  settings?: Record<string, unknown>;
  instruments?: string[];
}

export interface ScannerRunRequest {
  watchlistId?: string | null;
  symbol?: string | null;
  profile?: string | null;
}
