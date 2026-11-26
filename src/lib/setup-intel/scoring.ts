/**
 * Phase 9 — Deterministic setup scoring engine (spec §4/§5).
 *
 * weightedPercent = Σ(score_i × w_i) / Σ(max_i × w_i) × 100 over ENABLED
 * categories only. Identical inputs + identical profile → identical output
 * (tested). The outcome NEVER overrides the risk engine, an invalid stop, an
 * invalid size, an active mandatory news blackout, missing critical data or
 * critical conflicts — the default favors capital protection (NO_TRADE).
 */
import Decimal from "decimal.js";
import type {
  CategoryScore,
  SetupOutcomeReason,
  DataQualityReport,
  SetupClassification,
  SetupEvaluationInput,
  SetupOutcome,
} from "./types";
import type { SetupProfileDefinition } from "./profiles";
import { SETUP_ENGINE_VERSION } from "./profiles";
import {
  analyzeEntry,
  analyzeLiquidity,
  analyzeMarketContext,
  analyzeNews,
  analyzeRisk,
  analyzeSession,
  analyzeStructure,
  analyzeVolatility,
  type AnalyzerContext,
  type NewsEngineSummary,
  type RiskEngineSummary,
} from "./analyzers";
import { buildConfluenceReport } from "./confluence";
import { assessDataQuality } from "./data-quality";
import { relevanceForInstrument } from "@/lib/calendar/impact-mapping";

// ─── RR analyzer (arithmetic on supplied prices — shared with the calc engine semantics) ──

export function computeRewardRatio(input: SetupEvaluationInput): number | null {
  try {
    const entry = new Decimal(input.entryPrice);
    const sl = new Decimal(input.stopLossPrice);
    const riskDist = entry.minus(sl).abs();
    if (riskDist.lessThanOrEqualTo(0)) return null;
    const nearestTarget = input.targetPrices
      .map((t) => new Decimal(t))
      .filter((t) => t.minus(entry).abs().greaterThan(0))
      .sort((a, b) => a.minus(entry).abs().comparedTo(b.minus(entry).abs()))[0];
    if (!nearestTarget) return null;
    return nearestTarget.minus(entry).abs().div(riskDist).toDecimalPlaces(2).toNumber();
  } catch {
    return null;
  }
}

function analyzeRR(input: SetupEvaluationInput, ctx: AnalyzerContext): CategoryScore {
  const w = ctx.profileWeights.RR;
  const max = 10;
  const rr = computeRewardRatio(input);
  if (rr == null) {
    return {
      category: "RR",
      score: 0,
      max,
      weight: w,
      status: "MISSING",
      evidence: [],
      missing: [
        "valid entry/SL/target geometry (entry must differ from SL; at least one target beyond entry)",
      ],
      contradictions: ["Invalid trade geometry — the risk engine rejects this independently"],
      explanation:
        "Reward-to-risk could not be computed from the supplied prices (deterministic arithmetic, no estimation).",
    };
  }
  const evidence = [
    {
      code: "RR_COMPUTED",
      message: `Nearest-target reward:risk = ${rr}:1 (deterministic arithmetic on supplied prices).`,
    },
  ];
  const contradictions: string[] = [];
  let score: number;
  let status: CategoryScore["status"];
  if (rr < 1) {
    score = 0;
    status = "CONFLICTED";
    contradictions.push(`RR ${rr}:1 is below 1 — the plan risks more than it targets`);
  } else if (rr < (ctx.config.minRewardRisk || 1)) {
    score = 3;
    status = "WEAK";
    contradictions.push(`RR ${rr}:1 is below the profile minimum ${ctx.config.minRewardRisk}:1`);
  } else if (rr >= 3) {
    score = max;
    status = "STRONG";
  } else if (rr >= 2) {
    score = 8;
    status = "STRONG";
  } else if (rr >= 1.5) {
    score = 6;
    status = "MODERATE";
  } else {
    score = 5;
    status = "MODERATE";
  }
  return {
    category: "RR",
    score,
    max,
    weight: w,
    status,
    evidence,
    missing: [],
    contradictions,
    explanation: `RR ${rr}:1 against the profile minimum ${ctx.config.minRewardRisk}:1. Score ${score}/${max}.`,
  };
}

// ─── HTF bias analyzer ───────────────────────────────────────────────────────

function analyzeHtfBias(input: SetupEvaluationInput, ctx: AnalyzerContext): CategoryScore {
  const w = ctx.profileWeights.HTF_BIAS;
  const max = 10;
  const bias = input.htfBias;
  if (!bias) {
    return {
      category: "HTF_BIAS",
      score: 0,
      max,
      weight: w,
      status: "MISSING",
      evidence: [],
      missing: ["higher-timeframe bias (direction + timeframe)"],
      contradictions: [],
      explanation: "No higher-timeframe bias supplied — alignment is NOT inferred.",
    };
  }
  const aligned = bias.direction === (input.direction === "LONG" ? "BULLISH" : "BEARISH");
  const evidence = [
    {
      code: `HTF_${bias.direction}`,
      message: `HTF bias ${bias.direction.toLowerCase()} on ${bias.timeframe} (supplied).`,
      direction: bias.direction,
      provenance: bias.provenance,
    },
  ];
  let score: number;
  let status: CategoryScore["status"];
  if (aligned) {
    score = max;
    status = "STRONG";
  } else if (bias.direction === "NEUTRAL") {
    score = 4;
    status = "NEUTRAL";
  } else {
    score = 0;
    status = "CONFLICTED";
  }
  return {
    category: "HTF_BIAS",
    score,
    max,
    weight: w,
    status,
    evidence,
    missing: [],
    contradictions: aligned
      ? []
      : [
          `HTF bias ${bias.direction.toLowerCase()} opposes the ${input.direction.toLowerCase()} direction`,
        ],
    explanation: `HTF ${bias.timeframe} bias ${bias.direction.toLowerCase()} vs ${input.direction.toLowerCase()} trade. Score ${score}/${max}.`,
  };
}

// ─── Scoring + classification + outcome ──────────────────────────────────────

export interface ScoreComputationInput {
  evaluation: SetupEvaluationInput;
  profile: SetupProfileDefinition;
  now: Date;
  risk?: RiskEngineSummary;
  news?: NewsEngineSummary;
}

export interface ScoreComputationResult {
  categories: CategoryScore[];
  weightedPercent: number;
  classification: SetupClassification;
  outcome: SetupOutcome;
  outcomeReasons: SetupOutcomeReason[];
  confluence: ReturnType<typeof buildConfluenceReport>;
  dataQuality: DataQualityReport;
  rewardRatio: number | null;
  context: ReturnType<typeof analyzeMarketContext>;
}

export function computeSetupScore(args: ScoreComputationInput): ScoreComputationResult {
  const { evaluation, profile, now, risk, news } = args;
  const config = profile.config;
  const dataQuality = assessDataQuality(evaluation, now);
  const context = analyzeMarketContext(evaluation);

  // Confluence needs the category evidence — computed twice by design: first
  // pass over the structural analyzers, then CONFLUENCE itself is scored.
  const partialCtx: AnalyzerContext = {
    profileWeights: profile.weights,
    config,
    dataQuality,
    risk,
    news,
    confluence: {
      supporting: [],
      conflicting: [],
      correlated: [],
      duplicates: [],
      missingConfirmations: [],
    },
  };

  const htf = analyzeHtfBias(evaluation, partialCtx);
  const structure = analyzeStructure(evaluation, partialCtx, context);
  const liquidity = analyzeLiquidity(evaluation, partialCtx);
  const entry = analyzeEntry(evaluation, partialCtx, context);
  const rr = analyzeRR(evaluation, partialCtx);
  const riskCat = analyzeRisk(evaluation, partialCtx);
  const newsCat = analyzeNews(partialCtx);
  const sessionCat = analyzeSession(evaluation, partialCtx);
  const volatilityCat = analyzeVolatility(evaluation, partialCtx);

  const baseCategories = [
    htf,
    structure,
    liquidity,
    entry,
    rr,
    riskCat,
    newsCat,
    sessionCat,
    volatilityCat,
  ];
  const confluenceReport = buildConfluenceReport(evaluation, baseCategories, config, dataQuality);

  // CONFLUENCE score: independent supporting narratives (after dedupe) vs conflicts.
  const correlatedCodes = new Set(confluenceReport.correlated.flatMap((c) => c.codes.slice(1)));
  const duplicateCount = confluenceReport.duplicates.reduce((n, d) => n + d.codes.length - 1, 0);
  const independentSupport = confluenceReport.supporting.filter((e) =>
    !correlatedCodes.has(e.code) && e.direction !== undefined
      ? e.direction === (evaluation.direction === "LONG" ? "BULLISH" : "BEARISH")
      : false,
  );
  const criticalConflicts = confluenceReport.conflicting.filter(
    (c) => c.severity === "CRITICAL",
  ).length;
  const warnConflicts = confluenceReport.conflicting.filter((c) => c.severity === "WARN").length;
  const independence = Math.max(0, independentSupport.length - duplicateCount);
  const confluenceMax = 10;
  const confluenceScore = Math.max(
    0,
    Math.min(confluenceMax, independence * 2 - criticalConflicts * 3 - warnConflicts),
  );
  const confluenceCat: CategoryScore = {
    category: "CONFLUENCE",
    score: confluenceScore,
    max: confluenceMax,
    weight: profile.weights.CONFLUENCE,
    status:
      criticalConflicts > 0
        ? "CONFLICTED"
        : independence >= 3
          ? "STRONG"
          : independence >= 1
            ? "MODERATE"
            : "MISSING",
    evidence: confluenceReport.supporting,
    missing: confluenceReport.missingConfirmations,
    contradictions: confluenceReport.conflicting.map((c) => c.message),
    explanation: `Confluence: ${independence} independent supporting observation(s) (correlated groups collapsed), ${criticalConflicts} critical and ${warnConflicts} warning conflict(s). Score ${confluenceScore}/${confluenceMax}.`,
  };

  const enabled = [...baseCategories, confluenceCat].filter(
    (c) => !config.disabledCategories.includes(c.category),
  );
  const weightedSum = enabled.reduce((sum, c) => sum + c.score * c.weight, 0);
  const weightedMax = enabled.reduce((sum, c) => sum + c.max * c.weight, 0);
  const weightedPercent =
    weightedMax === 0 ? 0 : Math.round((weightedSum / weightedMax) * 100 * 100) / 100;

  // Classification (configurable thresholds, §5).
  const t = config.classificationThresholds;
  // §5 "conflicting critical evidence": the user's critical categories PLUS
  // direct structural opposition (HTF bias / structure / liquidity conflicted
  // against the trade direction are decisive evidence, not just weak points).
  const structuralCategories = ["HTF_BIAS", "STRUCTURE", "LIQUIDITY"];
  const criticalContradictions = enabled.some(
    (c) =>
      (config.criticalCategories.includes(c.category) ||
        structuralCategories.includes(c.category)) &&
      c.status === "CONFLICTED",
  );
  let classification: SetupClassification;
  if (criticalContradictions) classification = "INVALID";
  else if (weightedPercent >= t.excellent) classification = "EXCELLENT";
  else if (weightedPercent >= t.strong) classification = "STRONG";
  else if (weightedPercent >= t.moderate) classification = "MODERATE";
  else classification = "WEAK";

  // ── Outcome (§5 — protections in priority order; default favors NO_TRADE) ──
  const reasons: ScoreComputationResult["outcomeReasons"] = [];
  let outcome: SetupOutcome = "NO_TRADE";

  const riskBlocked = risk?.outcome === "BLOCK";
  const newsBlocked = news?.outcome === "BLOCK";
  const noContext = dataQuality.status === "INSUFFICIENT";

  if (noContext) {
    // §5: missing critical data → INSUFFICIENT_DATA (never dressed up as a
    // scored setup; RR/risk/news arithmetic alone is NOT setup quality).
    outcome = "INSUFFICIENT_DATA";
    reasons.push({
      code: "NO_MARKET_CONTEXT",
      message:
        "No market context, structure, liquidity, bias or confirmations were supplied — setup quality cannot be evaluated honestly.",
      severity: "CRITICAL",
    });
  } else if (riskBlocked) {
    outcome = "NO_TRADE";
    reasons.push({
      code: "RISK_ENGINE_BLOCK",
      message: "The Phase 4 risk engine returned BLOCK — no intelligence score can override it.",
      severity: "CRITICAL",
    });
  } else if (newsBlocked) {
    outcome = "NO_TRADE";
    reasons.push({
      code: "NEWS_BLACKOUT",
      message: "An active mandatory news blackout (Phase 8) caps the outcome to NO_TRADE.",
      severity: "CRITICAL",
    });
  } else if (criticalContradictions) {
    outcome = "NO_TRADE";
    reasons.push({
      code: "CRITICAL_CONFLICT",
      message: `Critical category conflict in: ${enabled
        .filter((c) => config.criticalCategories.includes(c.category) && c.status === "CONFLICTED")
        .map((c) => c.category)
        .join(", ")}.`,
      severity: "CRITICAL",
    });
  } else if (confluenceReport.missingConfirmations.length > 0) {
    outcome = "NO_TRADE";
    reasons.push({
      code: "MANDATORY_EVIDENCE_MISSING",
      message: `Profile-mandated evidence missing: ${confluenceReport.missingConfirmations.join(", ")}.`,
      severity: "CRITICAL",
    });
  } else if (weightedPercent < config.minScorePercent) {
    outcome = "NO_TRADE";
    reasons.push({
      code: "SCORE_BELOW_MINIMUM",
      message: `Weighted score ${weightedPercent}% is below the profile minimum ${config.minScorePercent}%.`,
      severity: "CRITICAL",
    });
  } else if (
    risk?.outcome === "ALLOW_WITH_WARNING" ||
    warnConflicts > 0 ||
    weightedPercent < config.warningBelowPercent
  ) {
    outcome = "TRADE_CANDIDATE_WITH_WARNINGS";
    if (risk?.outcome === "ALLOW_WITH_WARNING")
      reasons.push({
        code: "RISK_WARNINGS",
        message: "The risk engine approved with warnings.",
        severity: "WARN",
      });
    if (warnConflicts > 0)
      reasons.push({
        code: "EVIDENCE_WARNINGS",
        message: `${warnConflicts} warning-level conflict(s) in the evidence.`,
        severity: "WARN",
      });
    if (weightedPercent < config.warningBelowPercent)
      reasons.push({
        code: "LOW_SCORE",
        message: `Score ${weightedPercent}% is below the warning threshold ${config.warningBelowPercent}%.`,
        severity: "WARN",
      });
  } else {
    outcome = "TRADE_CANDIDATE";
    reasons.push({
      code: "ALL_GATES_PASSED",
      message: `Risk approved, news clear, mandatory evidence present, score ${weightedPercent}% ≥ minimum ${config.minScorePercent}%.`,
      severity: "INFO",
    });
  }

  if (news?.outcome === "INSUFFICIENT_DATA" && outcome !== "NO_TRADE") {
    reasons.push({
      code: "NEWS_DATA_UNPROVEN",
      message:
        "Calendar data unavailable — news exposure is UNPROVEN (Phase 8 §7). Treated as a warning, never an allow.",
      severity: "WARN",
    });
    if (outcome === "TRADE_CANDIDATE") outcome = "TRADE_CANDIDATE_WITH_WARNINGS";
  }
  if (dataQuality.staleFields.length > 0 && outcome === "TRADE_CANDIDATE") {
    outcome = "TRADE_CANDIDATE_WITH_WARNINGS";
    reasons.push({
      code: "STALE_DATA",
      message: `Stale context data: ${dataQuality.staleFields.join(", ")}.`,
      severity: "WARN",
    });
  }

  return {
    categories: [...enabled],
    weightedPercent,
    classification,
    outcome,
    outcomeReasons: reasons,
    confluence: confluenceReport,
    dataQuality,
    rewardRatio: computeRewardRatio(evaluation),
    context,
  };
}

/** Symbol→currency mapping surfaced in the UI (reuses the Phase 8 mapper). */
export function symbolRelevance(symbol: string) {
  return relevanceForInstrument(symbol);
}
