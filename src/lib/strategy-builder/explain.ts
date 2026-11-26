/**
 * Phase 13 — Strategy explainer (spec §9): human-readable explanation generated
 * FROM the structured rules via each condition's describe() — never generic text.
 */
import { getCondition } from "./catalog";
import type { RuleGroup, StrategyDefinitionDoc, TfScope } from "./types";

function tfLabel(scope: TfScope, def: StrategyDefinitionDoc): string {
  if (scope === "HTF") return def.meta.htfTimeframe ?? "HTF";
  return def.meta.entryTimeframe;
}

function groupText(group: RuleGroup, def: StrategyDefinitionDoc): string[] {
  const parts: string[] = [];
  for (const cond of group.conditions) {
    const d = getCondition(cond.type);
    if (!d) continue;
    const tf = cond.timeframe === "ENTRY" ? "" : `[${tfLabel(cond.timeframe, def)}] `;
    parts.push(`${tf}${d.describe(cond.params ?? {})}`);
  }
  for (const sub of group.groups) {
    const subParts = groupText(sub, def);
    if (subParts.length > 0) parts.push(`(${subParts.join(sub.op === "AND" ? " and " : " or ")})`);
  }
  return parts;
}

function joinRules(group: RuleGroup, def: StrategyDefinitionDoc): string {
  const parts = groupText(group, def);
  if (parts.length === 0) return "(no conditions configured)";
  return parts.join(group.op === "AND" ? ", and " : ", or ");
}

function levelText(source: string, params: Record<string, unknown>): string {
  switch (source) {
    case "CLOSE":
      return "the current close";
    case "PREV_HIGH":
      return "the previous candle high";
    case "PREV_LOW":
      return "the previous candle low";
    case "FVG_MIDPOINT":
      return "the FVG midpoint";
    case "FVG_BOUNDARY":
      return "the FVG boundary";
    case "OB_BOUNDARY":
      return "the order-block boundary";
    case "LIQUIDITY_LEVEL":
      return "the mapped liquidity level";
    case "STRUCTURE_LEVEL":
      return "the structure level";
    case "ATR_OFFSET":
      return `close ${Number(params.dir ?? 1) >= 0 ? "+" : "−"} ${Number(params.mult ?? 1)}× ATR`;
    case "FIXED":
      return `the fixed price ${String(params.price ?? "")}`;
    case "FIXED_PIPS":
      return `entry ${Number(params.dir ?? 1) >= 0 ? "+" : "−"} ${Number(params.pips ?? 0)} pips`;
    case "ATR_MULT":
      return `entry ${Number(params.dir ?? 1) >= 0 ? "+" : "−"} ${Number(params.mult ?? 1)}× ATR`;
    case "RR_MULTIPLE":
      return `${Number(params.rr ?? 2)}R`;
    case "SWING_LEVEL":
      return "the confirmed swing level";
    default:
      return source;
  }
}

export interface StrategyExplanationDoc {
  summary: string;
  entryLogic: string;
  exitLogic: string;
  filters: string;
  riskRules: string;
  timeframes: string;
  supportedMarkets: string;
  knownLimitations: string[];
}

/** Generate the full explanation from the ACTUAL configured rules (§9). */
export function generateExplanation(def: StrategyDefinitionDoc): StrategyExplanationDoc {
  const dir = def.entryAction.direction;
  const entryRoot = dir === "LONG" ? def.longEntry : def.shortEntry;
  const oppositeRoot = dir === "LONG" ? def.shortEntry : def.longEntry;
  const summary = `${def.meta.name} — a ${def.meta.category} ${dir === "LONG" ? "long-only" : "short-only"} strategy on ${def.meta.entryTimeframe}${def.meta.htfTimeframe ? ` with ${def.meta.htfTimeframe} higher-timeframe context` : ""}. ${def.meta.description || "No description provided."}`;
  const entryLogic = `Enter ${dir} when ALL of the following hold: ${joinRules(entryRoot, def)}. The signal fires at bar close; entry is attempted within ${def.entryAction.maxEntryDelayBars} bar(s) and requires a risk-reward of at least ${def.entryAction.minRR}R. Entry price is ${levelText(def.entryAction.entryPrice.source, def.entryAction.entryPrice.params)}.`;
  const exitBits: string[] = [];
  if (def.entryAction.stopLoss)
    exitBits.push(
      `protective stop at ${levelText(def.entryAction.stopLoss.source, def.entryAction.stopLoss.params)}`,
    );
  else exitBits.push("no initial stop-loss (not recommended)");
  if (def.entryAction.target)
    exitBits.push(
      `final target at ${levelText(def.entryAction.target.source, def.entryAction.target.params)}`,
    );
  for (const t of def.exit.partialTargets)
    exitBits.push(`partial close of ${t.percent}% at ${t.rMultiple}R`);
  if (def.exit.oppositeSignalExit)
    exitBits.push(
      `exit when the ${dir === "LONG" ? "short" : "long"} rule tree fires (${joinRules(oppositeRoot, def)})`,
    );
  if (def.exit.maxBarsInTrade != null)
    exitBits.push(`time-based exit after ${def.exit.maxBarsInTrade} bars`);
  if (def.exit.sessionCloseExit)
    exitBits.push(`exit at the ${def.exit.sessionCloseExit} session close`);
  if (exitBits.length === 0) exitBits.push("no exit rules configured");
  const filterBits: string[] = [];
  if (def.filters.sessions.length > 0)
    filterBits.push(`trading restricted to sessions: ${def.filters.sessions.join(", ")}`);
  if (def.filters.newsBlackoutMinutes > 0)
    filterBits.push(
      `no entries within ${def.filters.newsBlackoutMinutes} minutes of high-impact news (Phase 8 calendar)`,
    );
  if (def.filters.minAtrPoints != null)
    filterBits.push(`ATR at least ${def.filters.minAtrPoints} points`);
  if (def.filters.maxAtrPoints != null)
    filterBits.push(`ATR at most ${def.filters.maxAtrPoints} points`);
  if (def.filters.maxSpreadPoints != null)
    filterBits.push(`spread at most ${def.filters.maxSpreadPoints} points`);
  const limitations: string[] = [
    "Breakeven-after-TP1 and trailing stops are NOT available: the backtesting simulator cannot modify a position's stop after entry.",
    "Condition statuses reflect the engines' documented definitions (e.g. order blocks use the last-opposite-candle rule) — these are research heuristics, not universal standards.",
    "Backtests fill entries at the NEXT bar's open with spread and slippage; SL/TP fill AT their levels.",
    "A confluence/passed-conditions count is NOT a probability of winning (§16).",
  ];
  return {
    summary,
    entryLogic,
    exitLogic: `Position management: ${exitBits.join("; ")}.`,
    filters:
      filterBits.length > 0 ? `Filters: ${filterBits.join("; ")}.` : "No extra filters configured.",
    riskRules: `Risk ${def.risk.riskPercentPerTrade}% of account per trade (sized by the Phase 3 engine); RR capped at ${def.risk.maxRR}R. The risk engine's BLOCK decisions always override signals (§21).`,
    timeframes: `Entry ${def.meta.entryTimeframe}${def.meta.htfTimeframe ? ` · HTF ${def.meta.htfTimeframe}` : ""}${def.meta.ltfTimeframe ? ` · LTF ${def.meta.ltfTimeframe} (reserved)` : ""}.`,
    supportedMarkets: `Markets: ${def.meta.marketType}; instruments: ${def.meta.supportedInstruments.join(", ") || "any"}.`,
    knownLimitations: limitations,
  };
}
