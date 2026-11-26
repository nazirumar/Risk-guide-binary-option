/**
 * Phase 9 — Strategy evaluation profiles (spec §6).
 *
 * Templates, not mandatory trading systems. ICT/SMC-compatible profiles may
 * weight the ICT/SMC evidence objects (FVG, order block, breaker, premium/
 * discount, HTF alignment, session timing). Everything is user-configurable:
 * weights, enabled categories, minimum score, mandatory evidence, warning
 * thresholds, classification thresholds, and confluence dependency rules.
 * All profiles are owned by their user — no shared/global mutation path.
 */
import { z } from "zod";
import { SETUP_CATEGORIES, STRATEGY_TYPES, type SetupCategory, type StrategyType } from "./types";

/** Confluence dependency rules (§7): correlated evidence is not double-counted. */
export const DEPENDENCY_RULES = [
  "BOS_MSS_SAME_DIRECTION", // BOS and MSS in the same direction on the same
  // structure narrative are correlated — count the strongest, downweight the other
  "SWEEP_MSS_SEQUENCE", // sweep → MSS is a correlated sequence (one narrative)
  "HTF_BIAS_AND_ALIGNMENT", // HTF_ALIGNMENT confirmation duplicates HTF_BIAS
] as const;
export type DependencyRule = (typeof DEPENDENCY_RULES)[number];

/** The shipped base weights (§6 defaults — profiles may override any subset). */
export const DEFAULT_CATEGORY_WEIGHTS: Record<SetupCategory, number> = {
  HTF_BIAS: 15,
  STRUCTURE: 15,
  LIQUIDITY: 12,
  ENTRY: 12,
  RISK: 12,
  RR: 12,
  NEWS: 8,
  SESSION: 6,
  VOLATILITY: 4,
  CONFLUENCE: 4,
};

export const setupProfileWeightsSchema = z
  .object(
    Object.fromEntries(
      SETUP_CATEGORIES.map((c) => [c, z.number().min(0).max(100).optional()]),
    ) as Record<SetupCategory, z.ZodOptional<z.ZodNumber>>,
  )
  // Absent keys inherit the base weights; explicit values override.
  .transform((w) => ({ ...DEFAULT_CATEGORY_WEIGHTS, ...w }))
  .refine((w) => Object.values(w).some((v) => v > 0), {
    message: "At least one category weight must be positive.",
  });

export const setupProfileConfigSchema = z.object({
  /** Disabled categories are excluded from scoring AND from the denominator. */
  disabledCategories: z.array(z.enum(SETUP_CATEGORIES)).default([]),
  /** Minimum weighted percent (0–100) for a candidate recommendation. */
  minScorePercent: z.number().min(0).max(100).default(60),
  /** Classification thresholds (percent) — configurable (§5). */
  classificationThresholds: z
    .object({
      excellent: z.number().min(0).max(100).default(85),
      strong: z.number().min(0).max(100).default(70),
      moderate: z.number().min(0).max(100).default(50),
    })
    .refine((t) => t.excellent >= t.strong && t.strong >= t.moderate, {
      message: "Classification thresholds must descend (excellent ≥ strong ≥ moderate).",
    })
    .default({ excellent: 85, strong: 70, moderate: 50 }),
  /** Evidence codes that MUST be present (else the outcome is capped). */
  mandatoryEvidence: z.array(z.string().min(2).max(40)).max(20).default([]),
  /** Categories in which a CONFLICTED status caps the outcome to NO_TRADE. */
  criticalCategories: z.array(z.enum(SETUP_CATEGORIES)).default(["RISK", "NEWS"]),
  /** Confluence dependency rules enabled (configurable, §7). */
  dependencyRules: z.array(z.enum(DEPENDENCY_RULES)).default([...DEPENDENCY_RULES]),
  /** Minimum RR (reward:risk) considered acceptable — 0 disables the gate. */
  minRewardRisk: z.number().min(0).max(100).default(1),
  /** Warning threshold: score percent below which a warning is attached. */
  warningBelowPercent: z.number().min(0).max(100).default(45),
  /** Stale-context data (older than this many minutes) warns. */
  dataStaleWarningMinutes: z.number().min(1).max(14400).default(240),
  /** Maximum acceptable spread in pips (excess is a conflict, §7). */
  maxSpreadPips: z.number().min(0).max(100).default(3),
});

export const setupProfileBaseSchema = z.object({
  name: z.string().min(1).max(60),
  strategyType: z.enum(STRATEGY_TYPES),
  weights: setupProfileWeightsSchema,
  config: setupProfileConfigSchema.optional(),
});

export const setupProfileSchema = setupProfileBaseSchema.transform((p) => ({
  ...p,
  // Absent config → the full default config (all inner defaults applied).
  config: setupProfileConfigSchema.parse(p.config ?? {}),
}));

export type SetupProfileWeights = z.output<typeof setupProfileWeightsSchema>;
export type SetupProfileConfig = z.output<typeof setupProfileConfigSchema>;
export type SetupProfileDefinition = z.output<typeof setupProfileSchema>;

/** Parse stored profile JSON; throws on invalid (server decides fallback). */
export function parseSetupProfile(raw: unknown): SetupProfileDefinition {
  return setupProfileSchema.parse(raw);
}

// ─── Templates (§6 — examples, user-editable) ────────────────────────────────

/** Balanced default weights — the same map reused with tweaks per strategy. */
const baseWeights = (): SetupProfileWeights => ({ ...DEFAULT_CATEGORY_WEIGHTS });

const make = (
  name: string,
  strategyType: StrategyType,
  tweak: Partial<SetupProfileWeights> = {},
  config: Partial<SetupProfileConfig> = {},
): SetupProfileDefinition =>
  setupProfileSchema.parse({
    name,
    strategyType,
    weights: { ...baseWeights(), ...tweak },
    config,
  });

/** The shipped templates — restored by "restore defaults" (§6). */
export const DEFAULT_PROFILES: SetupProfileDefinition[] = [
  make(
    "ICT (default template)",
    "ICT",
    { LIQUIDITY: 16, SESSION: 8, VOLATILITY: 2 },
    {
      mandatoryEvidence: ["LIQUIDITY_SWEEP_OR_MSS"],
      minRewardRisk: 2,
    },
  ),
  make(
    "SMC (default template)",
    "SMC",
    { STRUCTURE: 16, LIQUIDITY: 14, VOLATILITY: 2 },
    {
      mandatoryEvidence: ["STRUCTURE_ALIGNMENT"],
      minRewardRisk: 2,
    },
  ),
  make(
    "Trend following (default template)",
    "TREND_FOLLOWING",
    { HTF_BIAS: 20, STRUCTURE: 16, LIQUIDITY: 6 },
    {
      minRewardRisk: 1.5,
    },
  ),
  make(
    "Breakout (default template)",
    "BREAKOUT",
    { VOLATILITY: 8, STRUCTURE: 16, LIQUIDITY: 14 },
    {
      minRewardRisk: 1.5,
    },
  ),
  make(
    "Reversal (default template)",
    "REVERSAL",
    { LIQUIDITY: 18, STRUCTURE: 14, SESSION: 4 },
    {
      criticalCategories: ["RISK", "NEWS", "LIQUIDITY"],
      minRewardRisk: 2,
    },
  ),
  make(
    "Range trading (default template)",
    "RANGE_TRADING",
    { HTF_BIAS: 8, ENTRY: 16, VOLATILITY: 8, LIQUIDITY: 10 },
    {
      minRewardRisk: 1,
    },
  ),
  make("Custom (default template)", "CUSTOM"),
];

/** The evaluation-engine version stamped on every snapshot (§11). */
export const SETUP_ENGINE_VERSION = "1.0.0";
