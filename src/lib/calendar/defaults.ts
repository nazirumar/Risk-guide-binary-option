/**
 * Phase 8 — News-risk configuration (spec §7).
 *
 * Zod-validated config persisted per user (NewsRiskSettings.config). The
 * DEFAULTS are examples — never hardcoded as universal rules: every window,
 * impact mode, currency and category is user-configurable. The risk-engine
 * integration mode (§8) lives here too so "warning only" vs "blocking rule"
 * is the user's choice.
 */
import { z } from "zod";
import { ECONOMIC_CATEGORIES, ECONOMIC_IMPACTS } from "./types";

export const newsRiskConfigSchema = z.object({
  /** Master switch — when false the news engine is inactive (disclosed). */
  enabled: z.boolean().default(true),
  /**
   * Blackout windows per impact, in MINUTES (§7 examples: 15 before / 30 after
   * for high impact — these are defaults, not universal rules).
   */
  windows: z
    .object({
      HIGH: z.object({
        beforeMin: z.number().min(0).max(1440),
        afterMin: z.number().min(0).max(1440),
      }),
      MEDIUM: z.object({
        beforeMin: z.number().min(0).max(1440),
        afterMin: z.number().min(0).max(1440),
      }),
      LOW: z.object({
        beforeMin: z.number().min(0).max(1440),
        afterMin: z.number().min(0).max(1440),
      }),
    })
    .default({
      HIGH: { beforeMin: 15, afterMin: 30 },
      MEDIUM: { beforeMin: 10, afterMin: 15 },
      LOW: { beforeMin: 0, afterMin: 0 },
    }),
  /**
   * How each impact's blackout behaves: OFF (ignore), WARN (allow with
   * warning), BLOCK. Per-impact so users can e.g. block HIGH only.
   */
  blackoutModes: z
    .object({
      HIGH: z.enum(["OFF", "WARN", "BLOCK"]).default("WARN"),
      MEDIUM: z.enum(["OFF", "WARN", "BLOCK"]).default("OFF"),
      LOW: z.enum(["OFF", "WARN", "BLOCK"]).default("OFF"),
    })
    .default({ HIGH: "WARN", MEDIUM: "OFF", LOW: "OFF" }),
  /** Currency watch list; empty = all mapped currencies apply. */
  watchCurrencies: z.array(z.string().length(3)).max(20).default([]),
  /** Disabled event categories (e.g. ignore central bank speeches). */
  disabledCategories: z
    .array(z.enum(ECONOMIC_CATEGORIES))
    .max(ECONOMIC_CATEGORIES.length)
    .default([]),
  /**
   * §7: "A missing or unavailable calendar must not silently produce an ALLOW
   * decision when news validation is mandatory." When true, unavailable/stale
   * calendar data yields INSUFFICIENT_DATA instead of ALLOW.
   */
  requireCalendarData: z.boolean().default(true),
  /** Calendar data older than this (hours) counts as stale. Default 48h. */
  dataMaxAgeHours: z
    .number()
    .min(1)
    .max(24 * 30)
    .default(48),
  /**
   * §8 — how the Phase 4 risk engine treats news-risk results for NEW trades.
   * OFF: engine ignores news; WARN: warning only; BLOCK: blocking rule.
   */
  riskEngineMode: z.enum(["OFF", "WARN", "BLOCK"]).default("WARN"),
  /** §11 — approaching-event notifications. */
  notifications: z
    .object({
      enabled: z.boolean().default(false),
      /** Minimum impact to notify about. */
      minImpact: z.enum(["HIGH", "MEDIUM", "LOW"]).default("HIGH"),
      /** Notify N minutes before the release. */
      minutesBefore: z.number().min(1).max(240).default(30),
      /** Optional currency filter; empty = mapped currencies of interest. */
      currencies: z.array(z.string().length(3)).max(20).default([]),
      /** Quiet hours (local server UTC HH:MM) — no notifications inside. */
      quietHours: z
        .object({
          start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        })
        .nullable()
        .default(null),
    })
    .default({
      enabled: false,
      minImpact: "HIGH",
      minutesBefore: 30,
      currencies: [],
      quietHours: null,
    }),
});

export type NewsRiskConfig = z.output<typeof newsRiskConfigSchema>;
export type NewsRiskConfigInput = z.input<typeof newsRiskConfigSchema>;

/** The shipped default — the trader is expected to customize it. */
export const DEFAULT_NEWS_RISK_CONFIG: NewsRiskConfig = newsRiskConfigSchema.parse({});

/** Impact rank for comparisons (notifications minImpact filter). */
export const IMPACT_RANK: Record<(typeof ECONOMIC_IMPACTS)[number], number> = {
  UNKNOWN: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
};

/** Parse + validate a stored config; falls back to defaults on any mismatch. */
export function parseNewsRiskConfig(raw: unknown): NewsRiskConfig {
  const parsed = newsRiskConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_NEWS_RISK_CONFIG;
}
