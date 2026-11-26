/**
 * Phase 13 — Strategy validation engine (spec §10).
 * Pure, definition-level. Dataset-dependent checks (INSUFFICIENT_DATA) are
 * appended by the server layer where dataset stats are known.
 */
import { getCondition } from "./catalog";
import type { ParamSpec } from "./catalog";
import {
  definitionShapeSchema,
  MAX_CONDITIONS_PER_GROUP,
  MAX_GROUP_DEPTH,
  MAX_TOTAL_CONDITIONS,
  type RuleGroup,
  type RuleCondition,
  type StrategyDefinitionDoc,
} from "./types";

export type ValidationSeverity = "ERROR" | "WARNING" | "INFO";

export interface ValidationIssue {
  code: string;
  severity: ValidationSeverity;
  rulePath: string;
  message: string;
  suggestion?: string;
}

export type ValidationStatus = "VALID" | "VALID_WITH_WARNINGS" | "INVALID" | "INSUFFICIENT_DATA";

export interface ValidationResult {
  status: ValidationStatus;
  issues: ValidationIssue[];
  stats: {
    conditionCount: number;
    maxDepth: number;
    longConditions: number;
    shortConditions: number;
    indicatorWarmupBars: number;
  };
}

function walkTree(
  group: RuleGroup,
  path: string,
  issues: ValidationIssue[],
  visited: Set<string>,
): { count: number; depth: number; indicatorNames: Set<string> } {
  if (visited.has(group.id)) {
    issues.push({
      code: "GROUP_CYCLE",
      severity: "ERROR",
      rulePath: path,
      message: "Rule group references itself (cycle).",
      suggestion: "Rebuild the group tree without shared references.",
    });
    return { count: 0, depth: 0, indicatorNames: new Set() };
  }
  visited.add(group.id);
  let count = 0;
  let depth = 1;
  const indicatorNames = new Set<string>();
  if (group.conditions.length > MAX_CONDITIONS_PER_GROUP) {
    issues.push({
      code: "GROUP_TOO_LARGE",
      severity: "ERROR",
      rulePath: path,
      message: `Group has ${group.conditions.length} conditions (max ${MAX_CONDITIONS_PER_GROUP}).`,
      suggestion: "Split into nested groups.",
    });
  }
  if (group.groups.length > 5) {
    issues.push({
      code: "TOO_MANY_SUBGROUPS",
      severity: "ERROR",
      rulePath: path,
      message: `Group has ${group.groups.length} nested groups (max 5).`,
      suggestion: "Flatten or merge conditions.",
    });
  }
  group.conditions.forEach((cond, i) => {
    count++;
    const condPath = `${path} > condition[${i}] ${cond.type}`;
    const def = getCondition(cond.type);
    if (!def) {
      issues.push({
        code: "UNKNOWN_CONDITION",
        severity: "ERROR",
        rulePath: condPath,
        message: `Condition type "${cond.type}" does not exist in the catalog.`,
        suggestion: "Pick a condition from the registry (the builder only offers catalog keys).",
      });
      return;
    }
    // Parameter validation against the catalog spec (§10 invalid parameters).
    for (const [name, spec] of Object.entries(def.params)) {
      const v = cond.params?.[name];
      const check = checkParam(spec, v);
      if (check)
        issues.push({
          code: "INVALID_PARAM",
          severity: "ERROR",
          rulePath: `${condPath}.${name}`,
          message: check,
          suggestion: `Allowed: ${spec.type}${spec.options ? ` (${spec.options.join("/")})` : ""}${spec.min != null ? `, min ${spec.min}` : ""}${spec.max != null ? `, max ${spec.max}` : ""}.`,
        });
    }
    for (const [name] of Object.entries(cond.params ?? {})) {
      if (!(name in def.params)) {
        issues.push({
          code: "UNKNOWN_PARAM",
          severity: "WARNING",
          rulePath: `${condPath}.${name}`,
          message: `Parameter "${name}" is not used by ${cond.type} and will be ignored.`,
          suggestion: "Remove the stale parameter.",
        });
      }
    }
  });
  for (const [i, sub] of (group.groups ?? []).entries()) {
    const r = walkTree(sub, `${path} > group[${i}](${sub.op})`, issues, visited);
    count += r.count;
    depth = Math.max(depth, r.depth + 1);
    for (const n of r.indicatorNames) indicatorNames.add(n);
  }
  if (depth > MAX_GROUP_DEPTH) {
    issues.push({
      code: "DEPTH_EXCEEDED",
      severity: "ERROR",
      rulePath: path,
      message: `Nesting depth ${depth} exceeds the limit (${MAX_GROUP_DEPTH}).`,
      suggestion: "Flatten nested groups.",
    });
  }
  return { count, depth, indicatorNames };
}

function checkParam(spec: ParamSpec, v: unknown): string | null {
  if (v === undefined || v === null) return null; // defaults apply
  if (spec.type === "number" || spec.type === "int") {
    if (typeof v !== "number" || !Number.isFinite(v))
      return `Expected a number, got ${JSON.stringify(v)}.`;
    if (spec.type === "int" && !Number.isInteger(v)) return `Expected an integer, got ${v}.`;
    if (spec.min != null && v < spec.min) return `Value ${v} is below the minimum ${spec.min}.`;
    if (spec.max != null && v > spec.max) return `Value ${v} is above the maximum ${spec.max}.`;
    return null;
  }
  if (spec.type === "bool")
    return typeof v === "boolean" ? null : `Expected boolean, got ${JSON.stringify(v)}.`;
  if (spec.type === "enum")
    return typeof v === "string" && (spec.options ?? []).includes(v)
      ? null
      : `Expected one of ${(spec.options ?? []).join(", ")}, got ${JSON.stringify(v)}.`;
  if (spec.type === "string")
    return typeof v === "string" ? null : `Expected a string, got ${JSON.stringify(v)}.`;
  return null;
}

const INDICATOR_KEYS = new Set([
  "emaFastAboveSlow",
  "emaFastBelowSlow",
  "emaCrossUp",
  "emaCrossDown",
  "priceAboveEma",
  "priceBelowEma",
  "emaSlopePositive",
  "emaSlopeNegative",
  "rsiBelow",
  "rsiAbove",
  "atrAbove",
  "atrBelow",
  "atrExpansion",
  "atrContraction",
  "macdPositive",
  "macdCrossUp",
  "donchianBreakoutUp",
  "donchianBreakoutDown",
  "rangeBoundaryTouch",
  "spreadAtrRatioBelow",
  "fvgAfterDisplacement",
]);

function collectIndicators(group: RuleGroup, set: Set<string>): void {
  for (const cond of group.conditions) {
    if (INDICATOR_KEYS.has(cond.type)) {
      for (const n of [
        "emaFast",
        "emaSlow",
        "rsi",
        "atr",
        "donchianHigh",
        "donchianLow",
        "macdLine",
        "macdSignal",
      ])
        set.add(n);
    }
  }
  for (const sub of group.groups) collectIndicators(sub, set);
}

/** Validate a strategy definition (structure + rules + actions + config). */
export function validateDefinition(raw: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  const shape = definitionShapeSchema.safeParse(raw);
  if (!shape.success) {
    return {
      status: "INVALID",
      issues: shape.error.issues.slice(0, 20).map((iss) => ({
        code: "SCHEMA_INVALID",
        severity: "ERROR" as const,
        rulePath: iss.path.join(".") || "(root)",
        message: iss.message,
        suggestion:
          "Fix the field type/value; the builder UI produces valid shapes by construction.",
      })),
      stats: {
        conditionCount: 0,
        maxDepth: 0,
        longConditions: 0,
        shortConditions: 0,
        indicatorWarmupBars: 0,
      },
    };
  }
  const def = raw as StrategyDefinitionDoc;
  const visited = new Set<string>();
  const long = walkTree(def.longEntry, `longEntry(${def.longEntry.op})`, issues, visited);
  const short = walkTree(def.shortEntry, `shortEntry(${def.shortEntry.op})`, issues, visited);
  const total = long.count + short.count;
  if (total === 0) {
    issues.push({
      code: "EMPTY_STRATEGY",
      severity: "ERROR",
      rulePath: "(root)",
      message: "The strategy has no conditions at all.",
      suggestion: "Add at least one entry condition.",
    });
  }
  const dir = def.entryAction.direction;
  const entryCount = dir === "LONG" ? long.count : short.count;
  if (entryCount === 0 && total > 0) {
    issues.push({
      code: "MISSING_ENTRY_CONDITIONS",
      severity: "ERROR",
      rulePath: dir === "LONG" ? "longEntry" : "shortEntry",
      message: `The ${dir} entry rule tree is empty — no ${dir === "LONG" ? "long" : "short"} signals can ever fire.`,
      suggestion: `Add conditions to the ${dir === "LONG" ? "long" : "short"} entry group (or switch the entry direction).`,
    });
  }
  // Exit sanity (§7/§10).
  const ex = def.exit;
  const partialSum = ex.partialTargets.reduce((s, t) => s + t.percent, 0);
  if (partialSum > 100.0001) {
    issues.push({
      code: "INVALID_PARTIAL_EXIT",
      severity: "ERROR",
      rulePath: "exit.partialTargets",
      message: `Partial exits total ${partialSum.toFixed(1)}% — cannot exceed 100%.`,
      suggestion: "Reduce the partial percentages.",
    });
  }
  for (const [i, t] of ex.partialTargets.entries()) {
    if (t.percent <= 0)
      issues.push({
        code: "INVALID_PARTIAL_EXIT",
        severity: "ERROR",
        rulePath: `exit.partialTargets[${i}]`,
        message: "Partial percentage must be positive.",
        suggestion: "Use a value between 1 and 100.",
      });
    if (i > 0 && t.rMultiple <= ex.partialTargets[i - 1].rMultiple)
      issues.push({
        code: "INVALID_PARTIAL_EXIT",
        severity: "WARNING",
        rulePath: `exit.partialTargets[${i}]`,
        message: "Partial targets should be in ascending R order.",
        suggestion: "Reorder the partial targets.",
      });
  }
  const hasAnyExit =
    ex.oppositeSignalExit ||
    ex.maxBarsInTrade != null ||
    ex.sessionCloseExit != null ||
    ex.partialTargets.length > 0 ||
    def.entryAction.target != null ||
    def.entryAction.stopLoss != null;
  if (!hasAnyExit) {
    issues.push({
      code: "NO_EXIT_RULES",
      severity: "WARNING",
      rulePath: "exit",
      message:
        "No stop-loss, target or exit rule configured — trades would only close at end-of-data.",
      suggestion: "Set a stop-loss and at least one target.",
    });
  }
  // RR sanity (§10 invalid RR configuration).
  if (def.entryAction.target?.source === "RR_MULTIPLE") {
    const rr = Number(def.entryAction.target.params.rr ?? 0);
    if (rr <= 0)
      issues.push({
        code: "INVALID_RR",
        severity: "ERROR",
        rulePath: "entryAction.target",
        message: "RR target must be positive.",
        suggestion: "Use e.g. 2 for a 2R target.",
      });
    if (rr < def.entryAction.minRR)
      issues.push({
        code: "INVALID_RR",
        severity: "ERROR",
        rulePath: "entryAction.minRR",
        message: `Minimum RR (${def.entryAction.minRR}) exceeds the target RR (${rr}) — the min-RR gate can never pass.`,
        suggestion: "Lower minRR or raise the target RR.",
      });
  }
  if (def.entryAction.minRR > def.risk.maxRR) {
    issues.push({
      code: "RISK_CONFLICT",
      severity: "ERROR",
      rulePath: "risk.maxRR",
      message: `risk.maxRR (${def.risk.maxRR}) is below the entry minRR (${def.entryAction.minRR}).`,
      suggestion: "Raise risk.maxRR.",
    });
  }
  if (def.entryAction.stopLoss?.source === "FIXED_PIPS") {
    const pips = Number(def.entryAction.stopLoss.params.pips ?? 0);
    if (pips <= 0)
      issues.push({
        code: "INVALID_PARAM",
        severity: "ERROR",
        rulePath: "entryAction.stopLoss",
        message: "Fixed-pips stop must be positive.",
        suggestion: "e.g. 20 pips.",
      });
  }
  // Filters sanity.
  if (
    def.filters.minAtrPoints != null &&
    def.filters.maxAtrPoints != null &&
    def.filters.minAtrPoints > def.filters.maxAtrPoints
  ) {
    issues.push({
      code: "FILTER_CONFLICT",
      severity: "ERROR",
      rulePath: "filters",
      message: "minAtrPoints exceeds maxAtrPoints.",
      suggestion: "Fix the ATR band.",
    });
  }
  // Conflicting conditions: identical condition in BOTH trees with opposite intent is legal
  // (HTF bias), so detect only the degenerate case: both trees empty of conditions was covered;
  // identical condition ids reused within one tree.
  const ids = new Set<string>();
  const dupCheck = (g: RuleGroup, path: string): void => {
    for (const c of g.conditions) {
      if (ids.has(c.id))
        issues.push({
          code: "DUPLICATE_CONDITION_ID",
          severity: "ERROR",
          rulePath: path,
          message: `Condition id "${c.id}" is used twice.`,
          suggestion: "Ids must be unique within a strategy.",
        });
      ids.add(c.id);
    }
    for (const sub of g.groups) dupCheck(sub, path);
  };
  dupCheck(def.longEntry, "longEntry");
  dupCheck(def.shortEntry, "shortEntry");

  // Indicator warmup estimate (§10 insufficient indicator warmup).
  const indNames = new Set<string>();
  collectIndicators(def.longEntry, indNames);
  collectIndicators(def.shortEntry, indNames);
  const warmup = indNames.size > 0 ? 60 : 0; // slowest engine default (slow EMA 30 + buffer)
  if (indNames.size > 0) {
    issues.push({
      code: "INDICATOR_WARMUP",
      severity: "INFO",
      rulePath: "(root)",
      message: `Strategy uses indicators — the first ~${warmup} bars are warm-up; evaluations there return NO_DATA.`,
      suggestion: undefined,
    });
  }
  if (def.meta.htfTimeframe && def.meta.htfTimeframe === def.meta.entryTimeframe) {
    issues.push({
      code: "HTF_EQUALS_ENTRY",
      severity: "WARNING",
      rulePath: "meta.htfTimeframe",
      message:
        "HTF timeframe equals the entry timeframe — higher-timeframe conditions evaluate the same data.",
      suggestion: "Pick a higher timeframe or clear it.",
    });
  }

  const errors = issues.filter((i) => i.severity === "ERROR");
  const warnings = issues.filter((i) => i.severity === "WARNING");
  const status: ValidationStatus =
    errors.length > 0 ? "INVALID" : warnings.length > 0 ? "VALID_WITH_WARNINGS" : "VALID";
  return {
    status,
    issues,
    stats: {
      conditionCount: total,
      maxDepth: Math.max(long.depth, short.depth),
      longConditions: long.count,
      shortConditions: short.count,
      indicatorWarmupBars: warmup,
    },
  };
}
