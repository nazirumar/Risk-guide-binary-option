/**
 * Phase 17 — Scanner defaults. All limits are bounded for the 8GB Windows
 * target, and every optional feature is OFF until explicitly enabled.
 */
import type { ScannerEvidenceCategory, ScannerRankingConfig, ScannerScoringConfig } from "./types";

export const DEFAULT_SCANNER_TIMEFRAMES = ["H4", "H1", "M15", "M5"] as const;

export const SCANNER_STRATEGY_PROFILES = [
  "ICT",
  "SMC",
  "CRT",
  "TREND_FOLLOWING",
  "BREAKOUT",
  "REVERSAL",
  "RANGE_TRADING",
  "LIQUIDITY_SWEEP",
  "FVG_CONTINUATION",
  "CUSTOM",
] as const;

export const SCANNER_SESSION_FILTERS = [
  "ASIA",
  "LONDON",
  "NEW_YORK",
  "LONDON_NEW_YORK_OVERLAP",
  "CUSTOM",
] as const;

export const SCANNER_CONFIG_LIMITS = {
  minIntervalMinutes: 5,
  maxIntervalMinutes: 1440,
  maxInstrumentsPerWatchlist: 100,
  maxWatchlistsPerUser: 30,
  maxTimeframesPerScan: 6,
  maxStrategiesPerInstrument: 5,
  maxCandidatesPerPage: 200,
  maxEvidenceRowsPerCandidate: 80,
  maxHistoryRows: 5000,
  maxAlertsPerHour: 30,
  alertCooldownMinutes: 5,
} as const;

/** Score weights sum to 100. DATA/RISK are hard gates, not weighted signals. */
export const DEFAULT_SCORE_WEIGHTS: Record<ScannerEvidenceCategory, number> = {
  DATA: 0,
  HTF_BIAS: 14,
  STRUCTURE: 16,
  LIQUIDITY: 14,
  ENTRY: 12,
  RR: 10,
  SESSION: 6,
  NEWS: 8,
  VOLATILITY: 6,
  CONFLUENCE: 8,
  STRATEGY: 6,
  RISK: 0,
};

export const DEFAULT_SCORING_CONFIG: ScannerScoringConfig = {
  weights: { ...DEFAULT_SCORE_WEIGHTS },
  minScore: 70,
  excellentScore: 85,
  strongScore: 75,
  moderateScore: 60,
  weakScore: 40,
  requireHtfAlignment: true,
  requireStructureConfirmation: true,
  requireRiskAllow: true,
  treatMissingNewsAsBlock: true,
};

export const DEFAULT_RANKING_CONFIG: ScannerRankingConfig = {
  weights: {
    HTF_BIAS: 1.2,
    STRUCTURE: 1.3,
    LIQUIDITY: 1.2,
    ENTRY: 1.1,
    RR: 1,
    SESSION: 0.8,
    NEWS: 1,
    VOLATILITY: 0.7,
    CONFLUENCE: 1.1,
    STRATEGY: 1.2,
  },
  correlationGroupBonusPenalty: 8,
  maxConcentrationPerGroup: 3,
};

export const DEFAULT_SCANNER_CONFIG = {
  enabled: false,
  scanIntervalMinutes: 15,
  minScore: DEFAULT_SCORING_CONFIG.minScore,
  maxConcurrentScans: 4,
  timeframes: [...DEFAULT_SCANNER_TIMEFRAMES],
  strategyProfiles: ["ICT"] as string[],
  sessionFilters: ["LONDON", "NEW_YORK"] as string[],
  newsFilters: {
    enabled: true,
    requireCalendarData: true,
    blackoutMinutesBefore: 15,
    blackoutMinutesAfter: 15,
    minImpact: "HIGH",
    disabledCategories: [] as string[],
  },
  riskFilters: {
    requireRiskAllow: true,
    maxOpenRiskPercent: 2,
    maxCorrelatedExposurePercent: 4,
    maxPositionCount: 5,
  },
  scoreWeights: { ...DEFAULT_SCORE_WEIGHTS } as Record<ScannerEvidenceCategory, number>,
  rankingWeights: { ...DEFAULT_RANKING_CONFIG.weights },
  alertPrefs: {
    enabled: false,
    minScore: 80,
    channels: { inApp: true, email: false, telegram: false },
    kinds: ["HIGH_QUALITY_CANDIDATE", "CANDIDATE_READY", "RISK_BLOCKED"] as string[],
    cooldownMinutes: SCANNER_CONFIG_LIMITS.alertCooldownMinutes,
    maxPerHour: SCANNER_CONFIG_LIMITS.maxAlertsPerHour,
  },
} as const;

/** Candidate is considered stale after 2× the slowest configured timeframe. */
export const SCANNER_EXPIRY_MULTIPLIER = 2;
