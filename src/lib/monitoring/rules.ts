/**
 * Phase 10 — Configurable alert-rule definitions (spec §5).
 *
 * Every threshold is USER-configurable and Zod-validated on write/read —
 * nothing universal is hardcoded. Defaults are sensible STARTING POINTS the
 * user is expected to tune per account and risk appetite.
 */
import { z } from "zod";
import { MONITORING_RULE_KEYS, SEVERITIES, type MonitoringRuleKey } from "./types";

/** Per-rule severity/threshold escalation shape shared by most rules. */
const percentThreshold = z.object({
  /** Base threshold — crossing it fires the alert at the rule's severity. */
  limitPercent: z.number().min(0).max(1000),
  /** Optional harder line — crossing it escalates the alert to CRITICAL (§7). */
  criticalPercent: z.number().min(0).max(1000).optional(),
});

const minutesThreshold = z.object({
  limitMinutes: z.number().min(1).max(14400),
});

export const MONITORING_RULE_THRESHOLD_SCHEMAS = {
  DAILY_LOSS: percentThreshold,
  DRAWDOWN: percentThreshold,
  MARGIN_LEVEL: z.object({
    /** Alert when margin level falls BELOW limitPercent. */
    limitPercent: z.number().min(1).max(10000),
    criticalPercent: z.number().min(1).max(10000).optional(),
  }),
  FREE_MARGIN: z.object({
    /** Alert when free margin falls BELOW limitPercent of equity. */
    limitPercent: z.number().min(0).max(100),
    criticalPercent: z.number().min(0).max(100).optional(),
  }),
  EQUITY_DECLINE: z.object({
    limitPercent: z.number().min(0).max(100),
    /** Window in which the drop must occur. */
    windowMinutes: z.number().min(1).max(1440).default(15),
  }),
  FLOATING_LOSS: percentThreshold,
  OPEN_RISK: z.object({
    limitPercent: z.number().min(0).max(1000),
    criticalPercent: z.number().min(0).max(1000).optional(),
    /** Portfolio concentration: one symbol's share of open risk ≥ limit. */
    symbolConcentrationPercent: z.number().min(1).max(100).default(60),
  }),
  MISSING_SL: z.object({}),
  STOP_PROXIMITY: z.object({
    /** % of the entry→stop distance already consumed by the current price. */
    proximityPercent: z.number().min(1).max(100),
  }),
  NEWS_EXPOSURE: z.object({
    windowMinutes: z.number().min(5).max(1440).default(30),
  }),
  CONNECTION_STALE: minutesThreshold,
  POSITION_CHANGE: z.object({}),
} as const satisfies Record<MonitoringRuleKey, z.ZodTypeAny>;

export type MonitoringRuleThresholds = {
  [K in MonitoringRuleKey]: z.output<(typeof MONITORING_RULE_THRESHOLD_SCHEMAS)[K]>;
};

export const monitoringRuleSchema = z.object({
  ruleKey: z.enum(MONITORING_RULE_KEYS),
  enabled: z.boolean().default(true),
  severity: z.enum(SEVERITIES).default("MEDIUM"),
  cooldownMinutes: z.number().int().min(0).max(14400).default(15),
  channels: z
    .object({
      inApp: z.boolean().default(true),
      email: z.boolean().default(false),
      telegram: z.boolean().default(false),
    })
    .default({ inApp: true, email: false, telegram: false }),
  scopeAccounts: z.array(z.string().cuid()).max(20).nullable().default(null),
  markets: z.array(z.enum(["FOREX"])).default(["FOREX"]),
  threshold: z.unknown(),
});

export type MonitoringRuleDefinition = z.output<typeof monitoringRuleSchema>;

/** Parse + validate a stored rule row (threshold checked per ruleKey). */
export function parseMonitoringRule(raw: {
  ruleKey: string;
  enabled: boolean;
  severity: string;
  cooldownMinutes: number;
  channels: unknown;
  scopeAccounts: unknown;
  markets: unknown;
  threshold: unknown;
}): MonitoringRuleDefinition & { threshold: unknown } {
  const base = monitoringRuleSchema.parse(raw);
  const thresholdSchema = MONITORING_RULE_THRESHOLD_SCHEMAS[base.ruleKey as MonitoringRuleKey];
  return { ...base, threshold: thresholdSchema.parse(base.threshold) };
}

/** The shipped defaults (§5) — user-editable, restored on demand. */
export const DEFAULT_MONITORING_RULES: (MonitoringRuleDefinition & { threshold: unknown })[] = [
  {
    ruleKey: "DAILY_LOSS",
    enabled: true,
    severity: "HIGH",
    cooldownMinutes: 30,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 5, criticalPercent: 8 },
  },
  {
    ruleKey: "DRAWDOWN",
    enabled: true,
    severity: "HIGH",
    cooldownMinutes: 60,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 10, criticalPercent: 15 },
  },
  {
    ruleKey: "MARGIN_LEVEL",
    enabled: true,
    severity: "HIGH",
    cooldownMinutes: 15,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 200, criticalPercent: 100 },
  },
  {
    ruleKey: "FREE_MARGIN",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 30,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 20, criticalPercent: 10 },
  },
  {
    ruleKey: "EQUITY_DECLINE",
    enabled: true,
    severity: "HIGH",
    cooldownMinutes: 15,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 2, windowMinutes: 15 },
  },
  {
    ruleKey: "FLOATING_LOSS",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 30,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 2, criticalPercent: 4 },
  },
  {
    ruleKey: "OPEN_RISK",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 60,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitPercent: 6, criticalPercent: 10, symbolConcentrationPercent: 60 },
  },
  {
    ruleKey: "MISSING_SL",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 240,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: {},
  },
  {
    ruleKey: "STOP_PROXIMITY",
    enabled: true,
    severity: "HIGH",
    cooldownMinutes: 15,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { proximityPercent: 20 },
  },
  {
    ruleKey: "NEWS_EXPOSURE",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 60,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { windowMinutes: 30 },
  },
  {
    ruleKey: "CONNECTION_STALE",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 30,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: { limitMinutes: 15 },
  },
  {
    ruleKey: "POSITION_CHANGE",
    enabled: true,
    severity: "INFO",
    cooldownMinutes: 0,
    channels: { inApp: true, email: false, telegram: false },
    scopeAccounts: null,
    markets: ["FOREX"],
    threshold: {},
  },
];

export const MONITORING_CONFIG_SCHEMA = z.object({
  enabled: z.boolean().default(false),
  portfolioMonitoring: z.boolean().default(false),
  quietHours: z
    .object({
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      timezone: z.string().max(60).default("UTC"),
    })
    .nullable()
    .default(null),
  criticalBypassQuietHours: z.boolean().default(true),
  retentionDays: z.number().int().min(7).max(3650).default(90),
});

export type MonitoringConfigurationValues = z.output<typeof MONITORING_CONFIG_SCHEMA>;
