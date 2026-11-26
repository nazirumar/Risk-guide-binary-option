/**
 * Phase 13 — Rule evaluation (spec §4/§16): deterministic AND/OR groups with
 * nesting, per-condition evidence, and bounded recursion. NO arbitrary code is
 * ever executed — conditions dispatch through the closed catalog registry.
 *
 * Group semantics (documented):
 *  - AND: satisfied iff every child is PASS (a NO_DATA child blocks).
 *  - OR:  satisfied iff at least one child is PASS.
 *  - WAITING propagates when nothing failed but some child is WAITING
 *    (e.g. FVG retest not yet reached) — surfaced as WAITING FOR CONFIRMATION.
 *  - NO_DATA propagates as insufficient data (never silently passes).
 */
import {
  getCondition,
  type CondContext,
  type AnalysisBundle,
  buildAnalysisBundle,
} from "./catalog";
import type {
  RuleGroup,
  RuleCondition,
  SignalEvaluation,
  GroupResult,
  ConditionResult,
  CondStatus,
  TfScope,
} from "./types";
import { MAX_GROUP_DEPTH, MAX_TOTAL_CONDITIONS } from "./types";
import type {
  Candle,
  IndicatorSet,
  StructureAnalysis,
  LiquidityAnalysis,
  FairValueGapExt,
  OrderBlockExt,
  SessionWindow,
} from "./bundle-types";

export interface EvalSideInput {
  candles: Candle[];
  index: number;
  indicators: IndicatorSet;
  pipSize: number;
  spreadPoints?: number | null;
  htf?: { candles: Candle[]; indicators: IndicatorSet } | null;
  news?: { available: boolean; events: { time: number; impact: string; currencies: string[] }[] };
  risk?: { allowed: boolean; reason: string };
}

export interface EvalSideOutput extends SignalEvaluation {
  bundle: AnalysisBundle;
}

interface Scope {
  candles: Candle[];
  index: number;
  indexOffset: number;
  indicators: IndicatorSet;
  bundle: AnalysisBundle;
}

/**
 * Bounded analysis window (§20 — avoids O(n²) evaluation over large datasets).
 * The engine analyses the LAST `EVAL_WINDOW` bars up to the current index:
 * all condition windows are ≤ 500 bars, structure/liquidity lookbacks fit, and
 * older period levels (e.g. previous MONTH on very small windows) honestly
 * return NO_DATA instead of being fabricated.
 */
export const EVAL_WINDOW = 1500;

function boundedSlice(candles: Candle[], endIndex: number): { candles: Candle[]; index: number } {
  const start = Math.max(0, endIndex - EVAL_WINDOW + 1);
  const slice = candles.slice(start, endIndex + 1);
  return { candles: slice, index: slice.length - 1 };
}

function scopeFor(input: EvalSideInput, tf: TfScope): Scope | null {
  if (tf === "HTF") {
    if (!input.htf || input.htf.candles.length === 0) return null;
    const bounded = boundedSlice(input.htf.candles, input.htf.candles.length - 1);
    return {
      candles: bounded.candles,
      index: bounded.index,
      indexOffset: input.htf.candles.length - bounded.candles.length,
      indicators: input.htf.indicators,
      bundle: buildAnalysisBundle(bounded.candles, bounded.index, input.pipSize),
    };
  }
  if (input.candles.length === 0) return null;
  const bounded = boundedSlice(input.candles, input.index);
  return {
    candles: bounded.candles,
    index: bounded.index,
    indexOffset: input.index - bounded.index,
    indicators: input.indicators,
    bundle: buildAnalysisBundle(bounded.candles, bounded.index, input.pipSize),
  };
}

/** Evaluate ONE condition with a prepared scope + once-per-pass bundle reuse. */
function evalCondition(
  cond: RuleCondition,
  entry: Scope,
  htfPrepared: Scope | null,
  input: EvalSideInput,
): ConditionResult {
  const def = getCondition(cond.type);
  const base: ConditionResult = {
    id: cond.id,
    type: cond.type,
    label: def?.label ?? cond.type,
    timeframe: cond.timeframe,
    status: "NO_DATA",
    detail: "",
  };
  if (!def) {
    return {
      ...base,
      status: "NO_DATA",
      detail: `unknown condition type "${cond.type}" (not in catalog)`,
    };
  }
  const scope = cond.timeframe === "HTF" ? htfPrepared : cond.timeframe === "LTF" ? null : entry;
  if (cond.timeframe === "LTF") {
    return {
      ...base,
      status: "NO_DATA",
      detail: "LTF scope is reserved for datasets with lower-timeframe data — use ENTRY scope",
    };
  }
  if (!scope) {
    return {
      ...base,
      status: "NO_DATA",
      detail:
        cond.timeframe === "HTF"
          ? "no HTF dataset configured for this evaluation"
          : "no candle data",
    };
  }
  const ctx: CondContext = {
    candles: scope.candles,
    index: scope.index,
    indexOffset: scope.indexOffset,
    bundle: scope.bundle,
    indicators: scope.indicators,
    pipSize: input.pipSize,
    nowMs: scope.candles[scope.index]?.time ?? 0,
    spreadPoints: input.spreadPoints ?? null,
    news: input.news,
    risk: input.risk,
    htf: htfPrepared
      ? {
          candles: htfPrepared.candles,
          bundle: htfPrepared.bundle,
          indicators: htfPrepared.indicators,
          indexOffset: htfPrepared.indexOffset,
        }
      : null,
  };
  try {
    const r = def.evaluate(ctx, cond.params ?? {});
    return { ...base, status: r.status, detail: r.detail };
  } catch (err) {
    return {
      ...base,
      status: "NO_DATA",
      detail: `condition error: ${err instanceof Error ? err.message : "unknown"}`,
    };
  }
}

function countConditions(group: RuleGroup): number {
  return group.conditions.length + group.groups.reduce((s, g) => s + countConditions(g), 0);
}

function depthOf(group: RuleGroup): number {
  return 1 + (group.groups.length > 0 ? Math.max(...group.groups.map(depthOf)) : 0);
}

/**
 * Evaluate a rule group tree against the input side. Throws on over-complex
 * trees (defensive — validation should catch this first, §10/§20).
 */
export function evaluateGroup(group: RuleGroup, input: EvalSideInput): EvalSideOutput {
  const total = countConditions(group);
  if (total > MAX_TOTAL_CONDITIONS)
    throw new Error(`Rule tree exceeds ${MAX_TOTAL_CONDITIONS} conditions (${total})`);
  if (depthOf(group) > MAX_GROUP_DEPTH)
    throw new Error(`Rule nesting exceeds depth ${MAX_GROUP_DEPTH}`);
  const entryScope = scopeFor(input, "ENTRY");
  if (!entryScope || input.index < 1) {
    return {
      satisfied: false,
      waiting: false,
      hasNoData: true,
      group: { id: group.id, op: group.op, satisfied: false, children: [] },
      conditions: [],
      bundle: entryScope?.bundle ?? ({} as AnalysisBundle),
    };
  }
  const htfPrepared = input.htf && input.htf.candles.length > 1 ? scopeFor(input, "HTF") : null;
  const conditions: ConditionResult[] = [];

  const walk = (g: RuleGroup, entry: Scope): GroupResult => {
    const kidResults: (ConditionResult | GroupResult)[] = [];
    for (const cond of g.conditions) {
      const r = evalCondition(cond, entry, htfPrepared, input);
      conditions.push(r);
      kidResults.push(r);
    }
    for (const sub of g.groups) {
      kidResults.push(walk(sub, entry));
    }
    const statusOf = (k: ConditionResult | GroupResult): CondStatus =>
      "status" in k ? k.status : k.satisfied ? "PASS" : "FAIL";
    const passes = kidResults.filter((k) => statusOf(k) === "PASS").length;
    // AND: every child PASS (a NO_DATA child cannot pass an AND gate).
    // OR: at least one child PASS.
    const satisfied =
      g.op === "AND"
        ? kidResults.length > 0 && kidResults.every((k) => statusOf(k) === "PASS")
        : passes > 0;
    return { id: g.id, op: g.op, satisfied, children: kidResults };
  };

  const root = walk(group, entryScope);
  const hasNoData = conditions.some((x) => x.status === "NO_DATA");
  const anyFail = conditions.some((x) => x.status === "FAIL");
  const anyWait = conditions.some((x) => x.status === "WAITING");
  // Signal semantics (§16): satisfied requires the tree to pass with ZERO
  // NO_DATA children (insufficient data never silently generates a signal).
  // WAITING: nothing failed but confirmation is pending → WAITING FOR CONFIRMATION.
  const satisfied = root.satisfied && !hasNoData;
  const waiting = !satisfied && !anyFail;
  return { satisfied, waiting, hasNoData, group: root, conditions, bundle: entryScope.bundle };
}
