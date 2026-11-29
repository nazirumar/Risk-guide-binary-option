import { db } from "@/lib/db";
import {
  buildAnalysisBundle,
  evaluateGroup,
  generateExplanation,
  type AnalysisBundle,
} from "@/lib/strategy-builder";
import type { RuleGroup, StrategyDefinitionDoc } from "@/lib/strategy-builder/types";
import { builtinTemplates } from "@/lib/strategy-builder/templates";
import { computeIndicator } from "@/lib/backtesting/strategies";
import type { Candle as BacktestCandle } from "@/lib/backtesting/types";
import { aggregateCandles, type Candle, type Timeframe } from "@/lib/market-data/timeframes";
import type { ScannerStrategyResult } from "@/lib/scanner/types";
import { stableHash } from "@/lib/scanner/identity";

/**
 * Phase 17 — strategy resolution/evaluation.
 *
 * Built-in scanner profiles are mapped to EXISTING strategy-builder templates;
 * nothing is reimplemented here. CUSTOM resolves an owned
 * BuilderStrategyVersion, whose JSON definition is immutable by construction.
 * All evaluations use an explicit endIndex and completed candles only.
 */

const PROFILE_TO_TEMPLATE: Record<string, string> = {
  ICT: "ict-smc",
  SMC: "liquidity-sweep-reversal",
  CRT: "mss-fvg-continuation",
  TREND_FOLLOWING: "ema-trend",
  BREAKOUT: "breakout",
  REVERSAL: "range-reversal",
  RANGE_TRADING: "range-reversal",
  LIQUIDITY_SWEEP: "liquidity-sweep-reversal",
  FVG_CONTINUATION: "mss-fvg-continuation",
};

function toBacktestCandles(
  candles: Array<{
    time: Date;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
  }>,
): BacktestCandle[] {
  return candles.map((c) => ({
    time: c.time.getTime(),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
}

export async function resolveStrategyDefinition(args: {
  userId: string;
  profile: string;
  strategyId?: string | null;
}): Promise<{
  id: string;
  version: string;
  definition: StrategyDefinitionDoc;
  definitionHash: string;
} | null> {
  const profile = args.profile.trim().toUpperCase();

  if (profile === "CUSTOM" && args.strategyId) {
    const row = await db.builderStrategy.findFirst({
      where: { id: args.strategyId, userId: args.userId },
      include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
    });
    const version = row?.versions?.[0];
    if (!row || !version?.definition) return null;
    const definition = version.definition as unknown as StrategyDefinitionDoc;
    return {
      id: row.id,
      version: `v${version.versionNumber}`,
      definition,
      definitionHash: stableHash(definition),
    };
  }

  const key = PROFILE_TO_TEMPLATE[profile] ?? "ict-smc";
  const template = builtinTemplates().find(
    (t: any) => t.key === key || t.id === key || t.profile === profile,
  ) as any;
  const definition: StrategyDefinitionDoc | null = template
    ? typeof template.build === "function"
      ? template.build()
      : typeof template.instantiate === "function"
        ? template.instantiate()
        : null
    : null;
  if (!definition) return null;
  return {
    id: key,
    version: "template",
    definition,
    definitionHash: stableHash(definition),
  };
}

/** Indicator names are derived recursively from the definition's condition types. */
function requiredIndicatorNames(definition: StrategyDefinitionDoc): string[] {
  const names = new Set<string>();
  const visit = (group: RuleGroup): void => {
    for (const condition of Array.isArray(group.conditions) ? group.conditions : []) {
      const type = condition.type;
      if (/ema/i.test(type)) {
        names.add("emaFast");
        names.add("emaSlow");
      }
      if (/rsi/i.test(type)) names.add("rsi");
      if (/atr/i.test(type)) names.add("atr");
      if (/donchian|rangeBoundary/i.test(type)) {
        names.add("donchianHigh");
        names.add("donchianLow");
      }
      if (/macd/i.test(type)) {
        names.add("macdLine");
        names.add("macdSignal");
      }
    }
    for (const child of Array.isArray(group.groups) ? group.groups : []) visit(child);
  };
  visit(definition.longEntry);
  visit(definition.shortEntry);
  return [...names].sort();
}

function computeIndicators(candles: BacktestCandle[], definition: StrategyDefinitionDoc) {
  const indicators: Record<string, (number | null)[]> = {};
  for (const name of requiredIndicatorNames(definition)) {
    indicators[name] = computeIndicator(name, candles) ?? [];
  }
  return indicators;
}

export function evaluateStrategyAt(args: {
  definition: StrategyDefinitionDoc;
  strategyId: string;
  strategyVersion: string;
  profile?: string;
  candles: BacktestCandle[];
  endIndex: number;
  htfCandles?: BacktestCandle[];
  pipSize?: number;
  news?: {
    available: boolean;
    events: Array<{ time: number; impact: string; currencies: string[] }>;
  };
  risk?: { allowed: boolean; reason: string };
}): ScannerStrategyResult & { bundle: AnalysisBundle; entryEval: any } {
  const pipSize = args.pipSize ?? 0.0001;
  const start = Math.max(0, args.endIndex - 1499);
  const visible = args.candles.slice(start, args.endIndex + 1);
  const index = visible.length - 1;
  const bundle = buildAnalysisBundle(visible, index, pipSize);
  const indicators = computeIndicators(visible, args.definition);

  const direction = args.definition.entryAction.direction;
  const entryRoot = (
    direction === "LONG" ? args.definition.longEntry : args.definition.shortEntry
  ) as RuleGroup;

  let htf: { candles: BacktestCandle[]; indicators: Record<string, (number | null)[]> } | null =
    null;
  if (args.htfCandles && args.htfCandles.length > 0) {
    const htfVisible = args.htfCandles.slice(Math.max(0, args.htfCandles.length - 1500));
    htf = {
      candles: htfVisible,
      indicators: computeIndicators(htfVisible, args.definition),
    };
  }

  const entryEval = evaluateGroup(entryRoot, {
    candles: visible,
    index,
    indicators,
    pipSize,
    htf,
    news: args.news,
    risk: args.risk,
  });

  const conditions = Array.isArray(entryEval.conditions) ? entryEval.conditions : [];
  const explanation = (() => {
    try {
      return generateExplanation(args.definition);
    } catch {
      return null;
    }
  })();
  const profile = args.profile ?? args.definition.meta.category.toUpperCase();

  return {
    strategyId: args.strategyId,
    strategyVersion: args.strategyVersion,
    profile,
    passed: Boolean(entryEval.satisfied),
    requiredConditionsPassed: conditions.filter((c: any) => c.status === "PASS").length,
    requiredConditionsFailed: conditions.filter((c: any) => c.status === "FAIL").length,
    conditionResults: conditions.map((c: any) => ({
      id: String(c.id ?? c.type ?? "condition"),
      scope: String(c.timeframe ?? c.scope ?? "ENTRY"),
      result: c.status === "PASS" ? "PASS" : c.status === "FAIL" ? "FAIL" : "NO_DATA",
      text: String(c.label ?? c.detail ?? c.type ?? "Condition"),
      required: true,
    })),
    explanation:
      typeof explanation === "string"
        ? explanation
        : explanation
          ? JSON.stringify(explanation)
          : null,
    definitionHash: stableHash(args.definition),
    bundle,
    entryEval,
  };
}

export function toCompletedBacktestCandles(
  candles: Array<{
    time: Date;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
  }>,
) {
  return toBacktestCandles(candles);
}

/**
 * Aggregate source candles and drop partial buckets/future candles. Only used
 * when a scan explicitly requests an HTF that is not already in the store.
 */
export function clipHtfCandles(args: {
  candles: Candle[];
  sourceTf: Timeframe;
  targetTf: Timeframe;
  analysisTimeMs: number;
}) {
  const agg = aggregateCandles(
    args.candles,
    args.targetTf,
    "TICK",
    args.analysisTimeMs,
    args.sourceTf,
  );
  const clipped = agg.candles.filter((c) => c.time.getTime() <= args.analysisTimeMs);
  return {
    candles: toBacktestCandles(clipped),
    dropped: agg.skippedIncomplete + agg.skippedMisaligned,
  };
}
