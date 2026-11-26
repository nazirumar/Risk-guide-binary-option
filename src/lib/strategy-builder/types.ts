/**
 * Phase 13 — Strategy Builder & Rule Designer: declarative definition types.
 *
 * SECURITY (spec §4/§21): strategies are STRUCTURED data only. There is no
 * field that can carry executable code; every condition type must exist in the
 * closed catalog registry (`catalog.ts`) and every parameter is Zod-validated.
 * Complexity is bounded (spec §20): depth ≤ MAX_GROUP_DEPTH, conditions per
 * group ≤ MAX_CONDITIONS_PER_GROUP, total conditions ≤ MAX_TOTAL_CONDITIONS.
 */
import { z } from "zod";
import { TIMEFRAMES } from "@/lib/backtesting/types";

// ─── Complexity bounds (§10/§20) ─────────────────────────────────────────────

export const MAX_GROUP_DEPTH = 3;
export const MAX_CONDITIONS_PER_GROUP = 15;
export const MAX_TOTAL_CONDITIONS = 40;
export const MAX_NESTED_GROUPS_PER_GROUP = 5;

// ─── Rule tree ───────────────────────────────────────────────────────────────

export const RULE_OP = ["AND", "OR"] as const;
export type RuleOp = (typeof RULE_OP)[number];

/** Logical scope of a condition's timeframe (§5I). */
export const TF_SCOPE = ["ENTRY", "HTF", "LTF"] as const;
export type TfScope = (typeof TF_SCOPE)[number];

export interface RuleCondition {
  id: string;
  /** Catalog key — MUST exist in the registry (closed set, §4). */
  type: string;
  timeframe: TfScope;
  params: Record<string, unknown>;
}

export interface RuleGroup {
  id: string;
  op: RuleOp;
  conditions: RuleCondition[];
  groups: RuleGroup[];
}

// ─── Entry / exit configuration (§6/§7 — engine-modelable subset) ────────────

export const ENTRY_PRICE_SOURCE = [
  "CLOSE",
  "PREV_HIGH",
  "PREV_LOW",
  "FVG_MIDPOINT",
  "FVG_BOUNDARY",
  "OB_BOUNDARY",
  "LIQUIDITY_LEVEL",
  "STRUCTURE_LEVEL",
  "ATR_OFFSET",
  "FIXED",
] as const;
export type EntryPriceSource = (typeof ENTRY_PRICE_SOURCE)[number];

export const LEVEL_SOURCE = [
  "FIXED_PIPS",
  "ATR_MULT",
  "STRUCTURE_LEVEL",
  "FVG_BOUNDARY",
  "SWING_LEVEL",
] as const;
export type LevelSource = (typeof LEVEL_SOURCE)[number];

export const TARGET_SOURCE = ["RR_MULTIPLE", "FIXED_PIPS", "ATR_MULT", "STRUCTURE_LEVEL"] as const;
export type TargetSource = (typeof TARGET_SOURCE)[number];

export interface PartialTarget {
  /** R multiple that triggers this partial close. */
  rMultiple: number;
  /** Percent of the position to close (all partials together ≤ 100). */
  percent: number;
}

export interface EntryActionConfig {
  direction: "LONG" | "SHORT";
  entryPrice: { source: EntryPriceSource; params: Record<string, unknown> };
  stopLoss: { source: LevelSource; params: Record<string, unknown> } | null;
  target: { source: TargetSource; params: Record<string, unknown> } | null;
  minRR: number;
  /** Bars allowed between signal and fill before the setup is dropped. */
  maxEntryDelayBars: number;
}

export interface ExitConfig {
  /** Exit when an opposite entry signal fires (simulator models this). */
  oppositeSignalExit: boolean;
  /** Close after N bars in trade (emitted by the compiled decide()). */
  maxBarsInTrade: number | null;
  /** Close at a session's end (session name from DEFAULT_SESSIONS). */
  sessionCloseExit: string | null;
  /**
   * Partial closes at R multiples (REDUCE_POSITION — simulator-supported, §7).
   * Percentages must sum to ≤ 100; the remainder rides to the final target/SL.
   */
  partialTargets: PartialTarget[];
}

export interface StrategyFilters {
  /** Session names the strategy may trade (empty = no session restriction). */
  sessions: string[];
  /** Phase 8 calendar gate (minutes before/after high-impact events). */
  newsBlackoutMinutes: number;
  minAtrPoints: number | null;
  maxAtrPoints: number | null;
  maxSpreadPoints: number | null;
}

export interface StrategyRiskConfig {
  /** Risk % per trade (mapped into the Phase 11 backtest account config). */
  riskPercentPerTrade: number;
  /** Maximum allowed RR-multiple targets sanity bound. */
  maxRR: number;
}

export interface StrategyMeta {
  name: string;
  description: string;
  /** Label / starting profile only — never a restriction (§3). */
  category: string;
  marketType: string;
  supportedInstruments: string[];
  entryTimeframe: string;
  htfTimeframe: string | null;
  ltfTimeframe: string | null;
}

/** The complete, immutable-per-version strategy definition (§11/§17). */
export interface StrategyDefinitionDoc {
  schemaVersion: 1;
  meta: StrategyMeta;
  longEntry: RuleGroup;
  shortEntry: RuleGroup;
  entryAction: EntryActionConfig;
  exit: ExitConfig;
  filters: StrategyFilters;
  risk: StrategyRiskConfig;
}

// ─── Evaluation results (§16 — explainable evidence) ─────────────────────────

export type CondStatus = "PASS" | "FAIL" | "WAITING" | "NO_DATA";

export interface ConditionResult {
  id: string;
  type: string;
  label: string;
  timeframe: TfScope;
  status: CondStatus;
  detail: string;
}

export interface GroupResult {
  id: string;
  op: RuleOp;
  satisfied: boolean;
  children: (ConditionResult | GroupResult)[];
}

export interface SignalEvaluation {
  satisfied: boolean;
  /** Aggregate: WAITING present but nothing failed → waiting for confirmation. */
  waiting: boolean;
  hasNoData: boolean;
  group: GroupResult;
  /** Flat per-condition table for the UI (§16). */
  conditions: ConditionResult[];
}

// ─── Zod schemas for the ACTION config parts (rules validated recursively) ──

export const conditionSchema = z.object({
  id: z.string().min(1).max(40),
  type: z
    .string()
    .min(3)
    .max(60)
    .regex(/^[a-z][a-zA-Z0-9]*$/),
  timeframe: z.enum(TF_SCOPE).default("ENTRY"),
  params: z.record(z.string(), z.unknown()).default({}),
});

export const partialTargetSchema = z.object({
  rMultiple: z.number().positive().max(50),
  percent: z.number().positive().max(100),
});

export const entryActionSchema = z.object({
  direction: z.enum(["LONG", "SHORT"]),
  entryPrice: z.object({
    source: z.enum(ENTRY_PRICE_SOURCE),
    params: z.record(z.string(), z.unknown()).default({}),
  }),
  stopLoss: z
    .object({
      source: z.enum(LEVEL_SOURCE),
      params: z.record(z.string(), z.unknown()).default({}),
    })
    .nullable()
    .default(null),
  target: z
    .object({
      source: z.enum(TARGET_SOURCE),
      params: z.record(z.string(), z.unknown()).default({}),
    })
    .nullable()
    .default(null),
  minRR: z.number().min(0.1).max(50).default(1),
  maxEntryDelayBars: z.number().int().min(1).max(50).default(3),
});

export const exitConfigSchema = z.object({
  oppositeSignalExit: z.boolean().default(false),
  maxBarsInTrade: z.number().int().min(1).max(5000).nullable().default(null),
  sessionCloseExit: z.string().max(40).nullable().default(null),
  partialTargets: z.array(partialTargetSchema).max(3).default([]),
});

export const filtersSchema = z.object({
  sessions: z.array(z.string().max(40)).max(6).default([]),
  newsBlackoutMinutes: z.number().int().min(0).max(1440).default(0),
  minAtrPoints: z.number().min(0).max(10_000).nullable().default(null),
  maxAtrPoints: z.number().min(0).max(100_000).nullable().default(null),
  maxSpreadPoints: z.number().min(0).max(10_000).nullable().default(null),
});

export const riskConfigSchema = z.object({
  riskPercentPerTrade: z.number().min(0.01).max(20).default(1),
  maxRR: z.number().min(0.5).max(50).default(10),
});

export const metaSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(2000).default(""),
  category: z.string().min(1).max(40),
  marketType: z.string().min(1).max(40).default("Forex"),
  supportedInstruments: z.array(z.string().min(2).max(20)).max(20).default(["EURUSD"]),
  entryTimeframe: z.enum(TIMEFRAMES),
  htfTimeframe: z.enum(TIMEFRAMES).nullable().default(null),
  ltfTimeframe: z.enum(TIMEFRAMES).nullable().default(null),
});

export const STRATEGY_CATEGORIES = [
  "ICT",
  "SMC",
  "CRT",
  "Trend Following",
  "Breakout",
  "Reversal",
  "Range Trading",
  "Liquidity Trading",
  "Price Action",
  "Indicator-Based",
  "Hybrid",
  "Custom",
] as const;

/** Shallow shape check used BEFORE the recursive walk (rejects non-objects). */
export const definitionShapeSchema = z.object({
  schemaVersion: z.literal(1),
  meta: metaSchema,
  entryAction: entryActionSchema,
  exit: exitConfigSchema,
  filters: filtersSchema,
  risk: riskConfigSchema,
  longEntry: z.object({ id: z.string(), op: z.enum(RULE_OP) }).passthrough(),
  shortEntry: z.object({ id: z.string(), op: z.enum(RULE_OP) }).passthrough(),
});

export type DefinitionShape = z.output<typeof definitionShapeSchema>;

/** Structural defaults for a fresh strategy (used by the builder UI). */
export function emptyGroup(
  op: RuleOp = "AND",
  id = `g${Math.random().toString(36).slice(2, 8)}`,
): RuleGroup {
  return { id, op, conditions: [], groups: [] };
}

export function emptyDefinition(meta: Partial<StrategyMeta> = {}): StrategyDefinitionDoc {
  return {
    schemaVersion: 1,
    meta: {
      name: "Untitled strategy",
      description: "",
      category: "Custom",
      marketType: "Forex",
      supportedInstruments: ["EURUSD"],
      entryTimeframe: "M15",
      htfTimeframe: null,
      ltfTimeframe: null,
      ...meta,
    },
    longEntry: emptyGroup("AND", "long-root"),
    shortEntry: emptyGroup("AND", "short-root"),
    entryAction: {
      direction: "LONG",
      entryPrice: { source: "CLOSE", params: {} },
      stopLoss: { source: "ATR_MULT", params: { mult: 1.5 } },
      target: { source: "RR_MULTIPLE", params: { rr: 2 } },
      minRR: 1.5,
      maxEntryDelayBars: 3,
    },
    exit: {
      oppositeSignalExit: false,
      maxBarsInTrade: null,
      sessionCloseExit: null,
      partialTargets: [],
    },
    filters: {
      sessions: [],
      newsBlackoutMinutes: 0,
      minAtrPoints: null,
      maxAtrPoints: null,
      maxSpreadPoints: null,
    },
    risk: { riskPercentPerTrade: 1, maxRR: 10 },
  };
}
