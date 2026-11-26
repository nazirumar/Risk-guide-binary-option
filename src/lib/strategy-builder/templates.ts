/**
 * Phase 13 — Built-in templates (spec §13). Each template uses ONLY real
 * catalog condition keys and engine-modelable entry/exit config — validated
 * in tests. Direction LONG by default; users flip entryAction.direction to
 * trade the mirrored logic (both rule trees ship populated).
 */
import {
  emptyDefinition,
  type StrategyDefinitionDoc,
  type RuleGroup,
  type RuleCondition,
} from "./types";

function cond(
  id: string,
  type: string,
  params: Record<string, unknown> = {},
  timeframe: RuleCondition["timeframe"] = "ENTRY",
): RuleCondition {
  return { id, type, timeframe, params };
}

function group(
  id: string,
  op: RuleGroup["op"],
  conditions: RuleCondition[],
  groups: RuleGroup[] = [],
): RuleGroup {
  return { id, op, conditions, groups };
}

function clone(doc: StrategyDefinitionDoc): StrategyDefinitionDoc {
  return JSON.parse(JSON.stringify(doc)) as StrategyDefinitionDoc;
}

function base(
  meta: Partial<StrategyDefinitionDoc["meta"]>,
  long: RuleGroup,
  short: RuleGroup,
  overrides: Partial<Pick<StrategyDefinitionDoc, "entryAction" | "exit" | "filters" | "risk">>,
): StrategyDefinitionDoc {
  const doc = emptyDefinition(meta);
  doc.longEntry = long;
  doc.shortEntry = short;
  Object.assign(doc.entryAction, overrides.entryAction ?? {});
  Object.assign(doc.exit, overrides.exit ?? {});
  Object.assign(doc.filters, overrides.filters ?? {});
  Object.assign(doc.risk, overrides.risk ?? {});
  return doc;
}

/** Template A — EMA Trend (indicator family). */
export function templateEmaTrend(): StrategyDefinitionDoc {
  return base(
    {
      name: "EMA Trend (template)",
      description:
        "Fast EMA above slow EMA with rising slope; price holds above the slow EMA. ATR floor avoids dead markets.",
      category: "Indicator-Based",
      entryTimeframe: "M15",
      htfTimeframe: "H1",
    },
    group("t-long", "AND", [
      cond("t-l1", "emaFastAboveSlow"),
      cond("t-l2", "emaSlopePositive", { ema: "emaSlow" }),
      cond("t-l3", "priceAboveEma", { ema: "emaSlow" }),
      cond("t-l4", "atrAbove", { minPoints: 5 }),
    ]),
    group("t-short", "AND", [
      cond("t-s1", "emaFastBelowSlow"),
      cond("t-s2", "emaSlopeNegative", { ema: "emaSlow" }),
      cond("t-s3", "priceBelowEma", { ema: "emaSlow" }),
      cond("t-s4", "atrAbove", { minPoints: 5 }),
    ]),
    {
      entryAction: {
        direction: "LONG",
        entryPrice: { source: "CLOSE", params: {} },
        stopLoss: { source: "ATR_MULT", params: { mult: 1.5, dir: -1 } },
        target: { source: "RR_MULTIPLE", params: { rr: 2 } },
        minRR: 1.5,
        maxEntryDelayBars: 3,
      },
      exit: {
        oppositeSignalExit: true,
        maxBarsInTrade: 120,
        sessionCloseExit: null,
        partialTargets: [{ rMultiple: 1, percent: 50 }],
      },
      filters: {
        sessions: [],
        newsBlackoutMinutes: 15,
        minAtrPoints: 5,
        maxAtrPoints: null,
        maxSpreadPoints: 30,
      },
      risk: { riskPercentPerTrade: 1, maxRR: 10 },
    },
  );
}

/** Template B — Breakout (Donchian + volatility expansion). */
export function templateBreakout(): StrategyDefinitionDoc {
  return base(
    {
      name: "Donchian Breakout (template)",
      description:
        "Closes beyond the prior 20-bar channel with expanding volatility — classic breakout continuation.",
      category: "Breakout",
      entryTimeframe: "M15",
    },
    group("b-long", "AND", [
      cond("b-l1", "donchianBreakoutUp"),
      cond("b-l2", "atrExpansion"),
      cond("b-l3", "bullBody"),
    ]),
    group("b-short", "AND", [
      cond("b-s1", "donchianBreakoutDown"),
      cond("b-s2", "atrExpansion"),
      cond("b-s3", "bearBody"),
    ]),
    {
      entryAction: {
        direction: "LONG",
        entryPrice: { source: "CLOSE", params: {} },
        stopLoss: { source: "ATR_MULT", params: { mult: 2, dir: -1 } },
        target: { source: "RR_MULTIPLE", params: { rr: 2.5 } },
        minRR: 1.5,
        maxEntryDelayBars: 2,
      },
      exit: {
        oppositeSignalExit: false,
        maxBarsInTrade: 200,
        sessionCloseExit: null,
        partialTargets: [{ rMultiple: 1.5, percent: 50 }],
      },
      filters: {
        sessions: ["London", "New York"],
        newsBlackoutMinutes: 15,
        minAtrPoints: 5,
        maxAtrPoints: null,
        maxSpreadPoints: 30,
      },
      risk: { riskPercentPerTrade: 0.75, maxRR: 10 },
    },
  );
}

/** Template C — Range Reversal (boundary rejection + momentum). */
export function templateRangeReversal(): StrategyDefinitionDoc {
  return base(
    {
      name: "Range Reversal (template)",
      description:
        "Rejection at the Donchian range boundary with momentum confirmation; targets the range midpoint region.",
      category: "Range Trading",
      entryTimeframe: "M15",
    },
    group("r-long", "AND", [
      cond("r-l1", "rangeBoundaryTouch", { period: 20, side: "LOW" }),
      cond("r-l2", "pinBarBull", { minBodyPosition: 0.6 }),
      cond("r-l3", "rsiBelow", { threshold: 38 }),
    ]),
    group("r-short", "AND", [
      cond("r-s1", "rangeBoundaryTouch", { period: 20, side: "HIGH" }),
      cond("r-s2", "pinBarBear", { minBodyPosition: 0.6 }),
      cond("r-s3", "rsiAbove", { threshold: 62 }),
    ]),
    {
      entryAction: {
        direction: "LONG",
        entryPrice: { source: "CLOSE", params: {} },
        stopLoss: { source: "ATR_MULT", params: { mult: 1.5, dir: -1 } },
        target: { source: "RR_MULTIPLE", params: { rr: 1.5 } },
        minRR: 1,
        maxEntryDelayBars: 3,
      },
      exit: {
        oppositeSignalExit: false,
        maxBarsInTrade: 96,
        sessionCloseExit: null,
        partialTargets: [],
      },
      filters: {
        sessions: [],
        newsBlackoutMinutes: 0,
        minAtrPoints: null,
        maxAtrPoints: null,
        maxSpreadPoints: 30,
      },
      risk: { riskPercentPerTrade: 1, maxRR: 10 },
    },
  );
}

/** Template D — Liquidity Sweep Reversal. */
export function templateLiquiditySweepReversal(): StrategyDefinitionDoc {
  return base(
    {
      name: "Liquidity Sweep Reversal (template)",
      description:
        "Sell-side liquidity swept, rejection close, and a confirmed bullish MSS — reversal with structure confirmation.",
      category: "Liquidity Trading",
      entryTimeframe: "M5",
      htfTimeframe: "H1",
    },
    group("ls-long", "AND", [
      cond("ls-l1", "sellSideSwept", { withinBars: 10 }),
      cond("ls-l2", "sweepAndRejection", { withinBars: 10 }),
      cond("ls-l3", "recentMSS", { withinBars: 20, direction: "LONG" }),
    ]),
    group("ls-short", "AND", [
      cond("ls-s1", "buySideSwept", { withinBars: 10 }),
      cond("ls-s2", "sweepAndRejection", { withinBars: 10 }),
      cond("ls-s3", "recentMSS", { withinBars: 20, direction: "SHORT" }),
    ]),
    {
      entryAction: {
        direction: "LONG",
        entryPrice: { source: "CLOSE", params: {} },
        stopLoss: { source: "ATR_MULT", params: { mult: 2, dir: -1 } },
        target: { source: "RR_MULTIPLE", params: { rr: 2.5 } },
        minRR: 1.5,
        maxEntryDelayBars: 3,
      },
      exit: {
        oppositeSignalExit: false,
        maxBarsInTrade: null,
        sessionCloseExit: "New York",
        partialTargets: [{ rMultiple: 1, percent: 50 }],
      },
      filters: {
        sessions: ["London", "New York"],
        newsBlackoutMinutes: 30,
        minAtrPoints: null,
        maxAtrPoints: null,
        maxSpreadPoints: 25,
      },
      risk: { riskPercentPerTrade: 0.5, maxRR: 10 },
    },
  );
}

/** Template E — MSS + FVG Continuation (HTF bias + entry-TF execution). */
export function templateMssFvgContinuation(): StrategyDefinitionDoc {
  const longTree = group(
    "mf-long",
    "AND",
    [],
    [
      group("mf-htf", "AND", [cond("mf-h1", "htfTrendUp", {}, "HTF")]),
      group("mf-entry", "AND", [
        cond("mf-e1", "recentMSS", { withinBars: 25, direction: "LONG" }),
        cond("mf-e2", "bullishFvgPresent", { unmitigatedOnly: true }),
        cond("mf-e3", "priceEnteredFvg", { direction: "LONG", withinBars: 10 }),
        cond("mf-e4", "fvgRejection", { direction: "LONG" }),
      ]),
    ],
  );
  const shortTree = group(
    "mf-short",
    "AND",
    [],
    [
      group("mf-htf-s", "AND", [cond("mf-h1s", "htfTrendDown", {}, "HTF")]),
      group("mf-entry-s", "AND", [
        cond("mf-e1s", "recentMSS", { withinBars: 25, direction: "SHORT" }),
        cond("mf-s2", "bearishFvgPresent", { unmitigatedOnly: true }),
        cond("mf-s3", "priceEnteredFvg", { direction: "SHORT", withinBars: 10 }),
        cond("mf-s4", "fvgRejection", { direction: "SHORT" }),
      ]),
    ],
  );
  return base(
    {
      name: "MSS + FVG Continuation (template)",
      description:
        "HTF bias gate; entry-TF MSS; price retests a fresh FVG and rejects — continuation with confluence.",
      category: "SMC",
      entryTimeframe: "M5",
      htfTimeframe: "H1",
    },
    longTree,
    shortTree,
    {
      entryAction: {
        direction: "LONG",
        entryPrice: { source: "CLOSE", params: {} },
        stopLoss: { source: "FVG_BOUNDARY", params: { dir: -1 } },
        target: { source: "RR_MULTIPLE", params: { rr: 2.5 } },
        minRR: 1.5,
        maxEntryDelayBars: 4,
      },
      exit: {
        oppositeSignalExit: false,
        maxBarsInTrade: null,
        sessionCloseExit: null,
        partialTargets: [{ rMultiple: 1, percent: 50 }],
      },
      filters: {
        sessions: ["London", "New York"],
        newsBlackoutMinutes: 30,
        minAtrPoints: null,
        maxAtrPoints: null,
        maxSpreadPoints: 25,
      },
      risk: { riskPercentPerTrade: 0.5, maxRR: 10 },
    },
  );
}

/** Template F — ICT / SMC full confluence (premium-discount + sweep + MSS + FVG + session + news + risk). */
export function templateIctSmc(): StrategyDefinitionDoc {
  const longTree = group(
    "ict-long",
    "AND",
    [],
    [
      group("ict-htf", "AND", [cond("ict-h1", "htfTrendUp", {}, "HTF")]),
      group("ict-confluence", "AND", [
        cond("ict-c1", "priceInDiscount", { threshold: 0.5 }),
        cond("ict-c2", "sellSideSwept", { withinBars: 15 }),
        cond("ict-c3", "recentMSS", { withinBars: 25, direction: "LONG" }),
        cond("ict-c4", "bullishFvgPresent", { unmitigatedOnly: true }),
        cond("ict-c5", "priceEnteredFvg", { direction: "LONG", withinBars: 12 }),
        cond("ict-c6", "inSession", { session: "London" }),
        cond("ict-c7", "noHighImpactNews", { minutes: 30 }),
        cond("ict-c8", "riskEngineAllows"),
      ]),
    ],
  );
  const shortTree = group(
    "ict-short",
    "AND",
    [],
    [
      group("ict-htf-s", "AND", [cond("ict-h1s", "htfTrendDown", {}, "HTF")]),
      group("ict-confluence-s", "AND", [
        cond("ict-c1s", "priceInPremium", { threshold: 0.5 }),
        cond("ict-c2s", "buySideSwept", { withinBars: 15 }),
        cond("ict-c3s", "recentMSS", { withinBars: 25, direction: "SHORT" }),
        cond("ict-c4s", "bearishFvgPresent", { unmitigatedOnly: true }),
        cond("ict-c5s", "priceEnteredFvg", { direction: "SHORT", withinBars: 12 }),
        cond("ict-c6s", "inSession", { session: "New York" }),
        cond("ict-c7s", "noHighImpactNews", { minutes: 30 }),
        cond("ict-c8s", "riskEngineAllows"),
      ]),
    ],
  );
  return base(
    {
      name: "ICT / SMC Confluence (template)",
      description:
        "HTF bias, discount/premium, liquidity sweep, MSS, FVG retest, session and news filters, risk gate — the full confluence profile.",
      category: "ICT",
      entryTimeframe: "M5",
      htfTimeframe: "H1",
    },
    longTree,
    shortTree,
    {
      entryAction: {
        direction: "LONG",
        entryPrice: { source: "CLOSE", params: {} },
        stopLoss: { source: "FVG_BOUNDARY", params: { dir: -1 } },
        target: { source: "RR_MULTIPLE", params: { rr: 3 } },
        minRR: 2,
        maxEntryDelayBars: 4,
      },
      exit: {
        oppositeSignalExit: false,
        maxBarsInTrade: null,
        sessionCloseExit: "New York",
        partialTargets: [{ rMultiple: 1, percent: 50 }],
      },
      filters: {
        sessions: ["London", "New York"],
        newsBlackoutMinutes: 30,
        minAtrPoints: null,
        maxAtrPoints: null,
        maxSpreadPoints: 25,
      },
      risk: { riskPercentPerTrade: 0.5, maxRR: 10 },
    },
  );
}

/** All templates (spec §13 A–F). */
export function builtinTemplates(): {
  key: string;
  title: string;
  build: () => StrategyDefinitionDoc;
}[] {
  return [
    { key: "ema-trend", title: "A — EMA Trend Strategy", build: templateEmaTrend },
    { key: "breakout", title: "B — Breakout Strategy", build: templateBreakout },
    { key: "range-reversal", title: "C — Range Reversal", build: templateRangeReversal },
    {
      key: "liquidity-sweep-reversal",
      title: "D — Liquidity Sweep Reversal",
      build: templateLiquiditySweepReversal,
    },
    {
      key: "mss-fvg-continuation",
      title: "E — MSS + FVG Continuation",
      build: templateMssFvgContinuation,
    },
    { key: "ict-smc", title: "F — ICT/SMC Custom Template", build: templateIctSmc },
  ];
}

/** Deep-clone helper for "use template" flows (duplicated → customized). */
export function instantiateTemplate(key: string, name?: string): StrategyDefinitionDoc | null {
  const t = builtinTemplates().find((x) => x.key === key);
  if (!t) return null;
  const doc = clone(t.build());
  if (name) doc.meta.name = name;
  return doc;
}
