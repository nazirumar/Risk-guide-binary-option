/**
 * Phase 10 — Live Forex monitoring types (spec §2/§4/§6).
 *
 * The monitoring layer CONSUMES the Phase 6 MT5 sync and WRAPS the Phase 4
 * risk engine (via risk-from-mt5.ts) and the Phase 8 calendar — it never
 * re-implements risk math and never trades. All Forex concepts (lots, margin,
 * pip risk) stay strictly separate from Binary Options (stake/payout/expiry).
 */

export const SEVERITIES = ["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_RANK: Record<Severity, number> = {
  INFO: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export const ALERT_CATEGORIES = [
  "ACCOUNT_RISK",
  "POSITION_RISK",
  "PORTFOLIO_RISK",
  "MARGIN_RISK",
  "DRAWDOWN",
  "DAILY_LOSS",
  "NEWS_RISK",
  "CONNECTION",
  "DATA_QUALITY",
  "POSITION_CHANGE",
  "SYSTEM",
] as const;
export type AlertCategory = (typeof ALERT_CATEGORIES)[number];

export const MONITORING_RULE_KEYS = [
  "DAILY_LOSS",
  "DRAWDOWN",
  "MARGIN_LEVEL",
  "FREE_MARGIN",
  "EQUITY_DECLINE",
  "FLOATING_LOSS",
  "OPEN_RISK",
  "MISSING_SL",
  "STOP_PROXIMITY",
  "NEWS_EXPOSURE",
  "CONNECTION_STALE",
  "POSITION_CHANGE",
] as const;
export type MonitoringRuleKey = (typeof MONITORING_RULE_KEYS)[number];

export const MONITORING_RULE_LABELS: Record<MonitoringRuleKey, string> = {
  DAILY_LOSS: "Daily loss threshold",
  DRAWDOWN: "Account drawdown",
  MARGIN_LEVEL: "Margin level",
  FREE_MARGIN: "Free margin",
  EQUITY_DECLINE: "Rapid equity decline",
  FLOATING_LOSS: "Position floating loss",
  OPEN_RISK: "Aggregate open risk",
  MISSING_SL: "Position without stop-loss",
  STOP_PROXIMITY: "Price approaching stop-loss",
  NEWS_EXPOSURE: "High-impact news exposure",
  CONNECTION_STALE: "MT5 connection stale",
  POSITION_CHANGE: "Position change",
};

export const ALERT_STATUSES = ["OPEN", "ACKNOWLEDGED", "RESOLVED"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

export const DATA_SOURCES = ["MT5_SYNC", "CALENDAR", "PORTFOLIO", "SYSTEM"] as const;
export type MonitoringDataSource = (typeof DATA_SOURCES)[number];

/** A condition detected during a monitoring cycle (§4). */
export interface Detection {
  ruleKey: MonitoringRuleKey;
  /** Proposed severity — the user's rule severity is the BASE; escalation
   *  (criticalLimit crossed) may raise it. Never lowered by the engine. */
  severity: Severity;
  category: AlertCategory;
  title: string;
  description: string;
  accountId?: string;
  positionTicket?: string;
  observedValue?: { value: string; label: string } | null;
  thresholdValue?: { value: string; label: string } | null;
  dataSource: MonitoringDataSource;
  /** ISO instant of the underlying data/event (not necessarily now). */
  eventAt: string;
  /** Stable condition identity — rule:account[:ticket|event] (§7). */
  dedupeKey: string;
}

/** A monitored MT5 position as supplied by the Phase 6 sync (§4B). */
export interface MonitoredPosition {
  ticket: string;
  symbol: string;
  direction: "BUY" | "SELL";
  volumeLots: number;
  entryPrice: number;
  currentPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  /** Floating P&L in the ACCOUNT currency (profit + swap + commission). */
  profit: number;
  swap: number;
  commission: number | null;
  openTime: string;
  syncedAt: string;
}

/** Account-level monitoring input, assembled from Mt5Account rows (§4A). */
export interface AccountMonitorInput {
  accountId: string;
  currency: string;
  balance: number;
  equity: number;
  marginUsed: number;
  freeMargin: number;
  /** equity / margin × 100 — null when no margin is used. */
  marginLevelPercent: number | null;
  /** Open-risk percent from the PHASE 4 engine (risk-from-mt5) when runnable. */
  openRiskPercent: number | null;
  dailyBaselineEquity: number | null;
  dailyBaselineDate: string | null;
  peakEquity: number;
  positions: MonitoredPosition[];
  previous: { equity: number; capturedAt: string } | null;
  dataCapturedAt: string;
  /** Phase 6 freshness of the underlying data. */
  freshness: "LIVE" | "RECENT" | "STALE" | "UNKNOWN";
}

export interface PortfolioAccountInput {
  accountId: string;
  currency: string;
  equity: number;
  /** Open-risk amount in the ACCOUNT currency (Phase 4 result) when known. */
  openRiskAmount: number | null;
  floatingPnl: number;
  positions: MonitoredPosition[];
}

export interface CalendarEventInput {
  providerEventId: string;
  eventName: string;
  currency: string;
  impact: "HIGH" | "MEDIUM" | "LOW" | null;
  scheduledAt: string;
}

// ─── Alert-engine types (§6/§7) ──────────────────────────────────────────────

export interface ExistingAlertRow {
  id: string;
  dedupeKey: string;
  status: AlertStatus;
  severity: Severity;
  escalationLevel: number;
  /** ISO — creation time of the current unresolved episode. */
  createdAt: string;
  /** ISO — last time the engine touched this alert (touch/retrigger/escalate). */
  updatedAt: string;
}

export interface RuleEngineConfig {
  ruleKey: MonitoringRuleKey;
  enabled: boolean;
  /** User-assigned base severity. */
  severity: Severity;
  cooldownMinutes: number;
}

/** Deterministic planned persistence actions for one cycle (§7). */
export interface AlertPlan {
  creates: Detection[];
  escalations: { alertId: string; from: Severity; to: Severity; detection: Detection }[];
  /** Cooldown-suppressed repeats — lastSeenAt/updatedAt touched, no notification. */
  touches: { alertId: string; detection: Detection; kind: "STILL_PRESENT" }[];
  /** Beyond cooldown repeats — same condition re-notified (§7 step 6). */
  retriggers: { alertId: string; detection: Detection }[];
  /** Conditions that cleared — alert resolved (§7 step 5). */
  resolutions: { alertId: string; note: string }[];
}
