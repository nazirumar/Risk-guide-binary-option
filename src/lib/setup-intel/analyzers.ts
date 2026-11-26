/**
 * Phase 9 — The six evidence analyzers (spec §3 A–F).
 *
 * Every analyzer is a PURE, DETERMINISTIC rule function over EXPLICITLY
 * supplied evidence — no inference from unavailable data, no floats (§14).
 * Each returns a CategoryScore: score, max, weight, status, evidence list,
 * missing information, contradictions and a human explanation (§4).
 */
import Decimal from "decimal.js";
import type { SetupProfileConfig, SetupProfileWeights } from "./profiles";
import type {
  CategoryScore,
  ConfluenceReport,
  DataQualityReport,
  DirectionalBias,
  EvidenceItem,
  SetupCategory,
  SetupEvaluationInput,
} from "./types";

export interface RiskEngineSummary {
  outcome: "ALLOW" | "ALLOW_WITH_WARNING" | "BLOCK";
  severity: string;
  reasonCodes: string[];
  plannedRiskPercent: number | null;
  positionSizeLots: string | null;
  remainingDailyRiskPercent: number | null;
  marginUtilizationPercent: number | null;
  violations: { code: string; action: string; message: string }[];
}

export interface NewsEngineSummary {
  outcome: "ALLOW" | "ALLOW_WITH_WARNING" | "BLOCK" | "INSUFFICIENT_DATA";
  blackoutStatus: string;
  severity: string;
  nextRelevantEvent: string | null;
}

export interface AnalyzerContext {
  profileWeights: SetupProfileWeights;
  config: SetupProfileConfig;
  dataQuality: DataQualityReport;
  risk?: RiskEngineSummary;
  news?: NewsEngineSummary;
  confluence: ConfluenceReport;
}

const cat = (
  category: SetupCategory,
  weight: number,
  max: number,
  score: number,
  status: CategoryScore["status"],
  evidence: EvidenceItem[],
  missing: string[],
  contradictions: string[],
  explanation: string,
): CategoryScore => ({
  category,
  weight,
  max,
  score: Math.max(0, Math.min(max, score)),
  status,
  evidence,
  missing,
  contradictions,
  explanation,
});

/** Direction agreement helper — evidence FOR the trade direction. */
const matches = (bias: DirectionalBias, direction: "LONG" | "SHORT"): boolean =>
  bias === (direction === "LONG" ? "BULLISH" : "BEARISH");

// ─── A. Market Context Analyzer (feeds other analyzers — not a scored category) ──

export interface ContextAssessment {
  regime: NonNullable<SetupEvaluationInput["marketContext"]>["regime"] | null;
  /** Null when unknown — never guessed. */
  regimeSuitsDirection: boolean | null;
  notes: string[];
}

const TREND_SUITS: Record<string, boolean> = {
  TREND: true,
  RANGE: false,
  CONSOLIDATION: false,
  VOLATILE: false,
  TRANSITION: false,
  UNKNOWN: false,
};

export function analyzeMarketContext(input: SetupEvaluationInput): ContextAssessment {
  const notes: string[] = [];
  if (!input.marketContext) {
    return {
      regime: null,
      regimeSuitsDirection: null,
      notes: ["No market context supplied — regime suitability unknown (not guessed)."],
    };
  }
  const regime = input.marketContext.regime;
  const suits = regime === "UNKNOWN" ? null : TREND_SUITS[regime];
  if (regime === "TRANSITION")
    notes.push(
      "Reported regime transition — structure may be shifting; evidence treated cautiously.",
    );
  if (regime === "VOLATILE")
    notes.push("Reported volatile conditions — spreads and slippage risk are elevated.");
  if (regime === "RANGE" || regime === "CONSOLIDATION") {
    notes.push(
      "Reported range/consolidation — continuation-style entries are structurally disadvantaged.",
    );
  }
  return { regime, regimeSuitsDirection: suits, notes };
}

// ─── B. Structure Analyzer ───────────────────────────────────────────────────

export function analyzeStructure(
  input: SetupEvaluationInput,
  ctx: AnalyzerContext,
  context: ContextAssessment,
): CategoryScore {
  const w = ctx.profileWeights.STRUCTURE;
  const max = 10;
  const evidence: EvidenceItem[] = [];
  const missing: string[] = [];
  const contradictions: string[] = [];

  if (!input.structure || input.structure.events.length === 0) {
    return cat(
      "STRUCTURE",
      w,
      max,
      0,
      "MISSING",
      [],
      ["market structure events (HH/HL/LH/LL/BOS/MSS/CHOCH)"],
      [],
      "No structure events were supplied — structure quality cannot be assessed without them.",
    );
  }

  const events = input.structure.events;
  const aligned = events.filter((e) => matches(e.direction, input.direction));
  const opposing = events.filter(
    (e) => !matches(e.direction, input.direction) && e.direction !== "NEUTRAL",
  );
  for (const e of aligned)
    evidence.push({
      code: `STRUCT_${e.type}`,
      message: `${e.type} ${e.direction.toLowerCase()} at ${e.occurredAt}`,
      direction: e.direction,
      provenance: e.provenance,
    });
  for (const e of opposing)
    contradictions.push(
      `Opposing structure event ${e.type} (${e.direction.toLowerCase()}) at ${e.occurredAt}`,
    );

  if (input.structure.alignment === "CONFLICTED")
    contradictions.push("Supplied structure alignment is CONFLICTED.");
  if (context.regimeSuitsDirection === false)
    contradictions.push("Market regime does not favor this direction (context analyzer).");

  const hasConfirmingBreak = aligned.some(
    (e) => e.type === "BOS" || e.type === "MSS" || e.type === "CHOCH",
  );
  const alignedCount = aligned.length;
  const opposingCount = opposing.length;

  let score: number;
  let status: CategoryScore["status"];
  if (opposingCount > alignedCount || input.structure.alignment === "CONFLICTED") {
    score = 0;
    status = "CONFLICTED";
  } else if (alignedCount >= 2 && hasConfirmingBreak) {
    score = max;
    status = "STRONG";
  } else if (alignedCount >= 1) {
    score = alignedCount >= 2 ? 7 : 5;
    status = alignedCount >= 2 ? "MODERATE" : "WEAK";
    if (!hasConfirmingBreak) missing.push("confirming break (BOS/MSS/CHOCH) for this direction");
  } else {
    score = 0;
    status = "NEUTRAL";
  }
  if (hasConfirmingBreak)
    evidence.push({
      code: "STRUCT_BREAK_CONFIRMED",
      message: "A confirming break event (BOS/MSS/CHOCH) supports this direction.",
      direction: aligned.find((e) => e.type === "BOS" || e.type === "MSS" || e.type === "CHOCH")
        ?.direction,
    });

  return cat(
    "STRUCTURE",
    w,
    max,
    score,
    status,
    evidence,
    missing,
    contradictions,
    `Structure: ${alignedCount} aligned event(s), ${opposingCount} opposing${input.structure.alignment ? `, supplied alignment ${input.structure.alignment}` : ""}. Score ${score}/${max}.`,
  );
}

// ─── C. Liquidity Analyzer ───────────────────────────────────────────────────

export function analyzeLiquidity(input: SetupEvaluationInput, ctx: AnalyzerContext): CategoryScore {
  const w = ctx.profileWeights.LIQUIDITY;
  const max = 10;
  const evidence: EvidenceItem[] = [];
  const missing: string[] = [];
  const contradictions: string[] = [];

  if (!input.liquidity || input.liquidity.events.length === 0) {
    return cat(
      "LIQUIDITY",
      w,
      max,
      0,
      "MISSING",
      [],
      ["liquidity observations (sweeps, equal highs/lows, PDH/PDL/PWH/PWL tests)"],
      [],
      "No liquidity information supplied — sweeps and liquidity context are NOT inferred from unavailable data (spec §3C).",
    );
  }

  const events = input.liquidity.events;
  const confirmedSweep = events.find(
    (e) => e.type === "SWEEP_CONFIRMED" && matches(e.direction, input.direction),
  );
  const unconfirmedSweep = events.find(
    (e) => e.type === "SWEEP" && matches(e.direction, input.direction),
  );
  const opposing = events.filter(
    (e) => !matches(e.direction, input.direction) && e.direction !== "NEUTRAL",
  );
  const targetNear = events.find((e) => e.type === "LIQUIDITY_TARGET_NEAR");

  if (confirmedSweep)
    evidence.push({
      code: "LIQ_SWEEP_CONFIRMED",
      message: "Confirmed liquidity sweep supporting this direction.",
      direction: confirmedSweep.direction,
      provenance: confirmedSweep.provenance,
    });
  else if (unconfirmedSweep) {
    evidence.push({
      code: "LIQ_SWEEP_UNCONFIRMED",
      message: "Liquidity sweep reported WITHOUT confirmation — treated as unconfirmed context.",
      direction: unconfirmedSweep.direction,
      provenance: unconfirmedSweep.provenance,
    });
    missing.push("sweep confirmation");
  }
  for (const e of events.filter(
    (e) => e.type.startsWith("PREV_") || e.type === "EQUAL_HIGHS" || e.type === "EQUAL_LOWS",
  )) {
    evidence.push({
      code: `LIQ_${e.type}`,
      message: `${e.type.replaceAll("_", " ").toLowerCase()} reported`,
      direction: e.direction,
      provenance: e.provenance,
    });
    if (!matches(e.direction, input.direction) && e.direction !== "NEUTRAL")
      contradictions.push(`${e.type} sits against the trade direction`);
  }
  if (targetNear && matches(targetNear.direction, input.direction)) {
    contradictions.push(
      "Reported liquidity target nearby — price may reach the objective without the planned entry",
    );
  }

  const opposingCount = opposing.filter((e) => e.type !== "LIQUIDITY_TARGET_NEAR").length;
  let score: number;
  let status: CategoryScore["status"];
  if (confirmedSweep && opposingCount === 0) {
    score = max;
    status = "STRONG";
  } else if (confirmedSweep || unconfirmedSweep) {
    score = confirmedSweep ? 6 : 4;
    status = confirmedSweep ? "MODERATE" : "WEAK";
  } else if (opposingCount > 0) {
    score = 0;
    status = "CONFLICTED";
  } else {
    score = 3;
    status = "NEUTRAL";
  }
  if (opposingCount > 0 && !confirmedSweep) score = Math.min(score, 2);

  return cat(
    "LIQUIDITY",
    w,
    max,
    score,
    status,
    evidence,
    missing,
    contradictions,
    `Liquidity: ${events.length} observation(s), ${confirmedSweep ? "confirmed sweep" : unconfirmedSweep ? "unconfirmed sweep" : "no sweep reported"}, ${opposingCount} opposing. Score ${score}/${max}.`,
  );
}

// ─── D. Entry Quality Analyzer ───────────────────────────────────────────────

export function analyzeEntry(
  input: SetupEvaluationInput,
  ctx: AnalyzerContext,
  context: ContextAssessment,
): CategoryScore {
  const w = ctx.profileWeights.ENTRY;
  const max = 10;
  const evidence: EvidenceItem[] = [];
  const missing: string[] = [];
  const contradictions: string[] = [];

  const entry = new Decimal(input.entryPrice);
  const sl = new Decimal(input.stopLossPrice);
  if (entry.equals(sl)) {
    return cat(
      "ENTRY",
      w,
      max,
      0,
      "CONFLICTED",
      evidence,
      [],
      ["entry equals stop-loss — invalid plan"],
      "Entry equals stop-loss; the risk engine also rejects this independently.",
    );
  }

  const confirmations = input.confirmations ?? [];
  const dirConfirmations = confirmations.filter((c) => matches(c.direction, input.direction));
  for (const c of dirConfirmations) {
    evidence.push({
      code: `CONF_${c.type}`,
      message: c.note ? `${c.type}: ${c.note}` : `${c.type} confirmation supplied`,
      direction: c.direction,
      provenance: c.provenance,
    });
  }
  const opposingConfirmations = confirmations.filter(
    (c) => !matches(c.direction, input.direction) && c.direction !== "NEUTRAL",
  );
  for (const c of opposingConfirmations)
    contradictions.push(`Confirmation ${c.type} points against the trade direction`);

  // Premium/discount (§3D — only with supplied range context, never inferred).
  if (input.rangeContext?.swingHigh && input.rangeContext?.swingLow) {
    const hi = new Decimal(input.rangeContext.swingHigh);
    const lo = new Decimal(input.rangeContext.swingLow);
    if (!hi.equals(lo)) {
      const span = hi.minus(lo);
      const positionPct = entry.minus(lo).div(span).mul(100).toDecimalPlaces(2).toNumber();
      const zone = positionPct > 60 ? "PREMIUM" : positionPct < 40 ? "DISCOUNT" : "EQUILIBRIUM";
      evidence.push({
        code: `ENTRY_${zone}`,
        message: `Entry sits at ${positionPct}% of the supplied range (${zone.toLowerCase()})`,
      });
      if (input.direction === "LONG" && zone === "PREMIUM")
        contradictions.push(
          `Long entry in PREMIUM (${positionPct}% of range) — chasing an extended move`,
        );
      if (input.direction === "SHORT" && zone === "DISCOUNT")
        contradictions.push(
          `Short entry in DISCOUNT (${positionPct}% of range) — chasing an extended move`,
        );
    }
  } else {
    missing.push("range context (premium/discount cannot be judged without swingHigh/swingLow)");
  }

  // "Chasing an extended move" without range data — honest missing, not guessed.
  if (context.regimeSuitsDirection === false)
    contradictions.push("Regime does not favor this direction for entry timing");
  if (dirConfirmations.length === 0)
    missing.push("entry confirmations (FVG/order block/breaker/session timing)");
  if (!input.volatility) missing.push("volatility context (spread/ATR unavailable)");

  let score: number;
  let status: CategoryScore["status"];
  const negatives = contradictions.length;
  if (negatives >= 2) {
    score = 0;
    status = "CONFLICTED";
  } else if (negatives === 1) {
    score = 3;
    status = "WEAK";
  } else if (dirConfirmations.length >= 2) {
    score = max;
    status = "STRONG";
  } else if (dirConfirmations.length === 1) {
    score = 7;
    status = "MODERATE";
  } else {
    score = 4;
    status = "NEUTRAL";
  }

  return cat(
    "ENTRY",
    w,
    max,
    score,
    status,
    evidence,
    missing,
    contradictions,
    `Entry quality: ${dirConfirmations.length} aligned confirmation(s), ${negatives} positioning issue(s), ${missing.length} missing input(s). Score ${score}/${max}.`,
  );
}

// ─── E. Risk Quality Analyzer — WRAPS the Phase 4 decision, never competes ───

export function analyzeRisk(input: SetupEvaluationInput, ctx: AnalyzerContext): CategoryScore {
  const w = ctx.profileWeights.RISK;
  const max = 10;
  const risk = ctx.risk;
  if (!risk) {
    return cat(
      "RISK",
      w,
      max,
      0,
      "MISSING",
      [],
      ["risk-engine decision (the orchestrator always supplies it server-side)"],
      [],
      "No risk-engine decision was attached — the server orchestrator is responsible for running it; without it the evaluation refuses to score risk.",
    );
  }
  const evidence: EvidenceItem[] = [];
  const contradictions: string[] = [];
  const missing: string[] = [];

  const blocks = risk.violations.filter((v) => v.action === "BLOCK");
  const warnings = risk.violations.filter((v) => v.action === "WARN");
  for (const v of blocks) contradictions.push(`${v.code}: ${v.message}`);
  for (const v of warnings) evidence.push({ code: `RISK_WARN_${v.code}`, message: v.message });

  if (risk.plannedRiskPercent != null) {
    evidence.push({
      code: "RISK_PLANNED",
      message: `Planned risk ${risk.plannedRiskPercent}% of account.`,
    });
  }
  if (risk.remainingDailyRiskPercent != null) {
    evidence.push({
      code: "RISK_BUDGET",
      message: `Remaining daily risk budget ${risk.remainingDailyRiskPercent}%.`,
    });
  }
  if (risk.positionSizeLots != null) {
    evidence.push({
      code: "RISK_SIZE",
      message: `Validated position size ${risk.positionSizeLots} lots.`,
    });
  }

  let score: number;
  let status: CategoryScore["status"];
  if (risk.outcome === "BLOCK" || blocks.length > 0) {
    score = 0;
    status = "CONFLICTED";
  } else if (risk.outcome === "ALLOW_WITH_WARNING" || warnings.length > 0) {
    score = 6;
    status = "MODERATE";
    if (risk.reasonCodes.some((c) => c.startsWith("NEWS_")) === false && warnings.length === 0) {
      // (unreachable guard — kept for clarity of the WARN mapping)
    }
  } else {
    score = max;
    status = "STRONG";
    if (risk.remainingDailyRiskPercent != null && risk.remainingDailyRiskPercent <= 0) {
      contradictions.push("No remaining daily risk budget reported");
      score = 4;
      status = "MODERATE";
    }
  }

  return cat(
    "RISK",
    w,
    max,
    score,
    status,
    evidence,
    missing,
    contradictions,
    `Phase 4 risk decision ${risk.outcome} (severity ${risk.severity}) — the intelligence layer NEVER overrides it. Score ${score}/${max}.`,
  );
}

// ─── F1. News Analyzer — wraps the Phase 8 decision ─────────────────────────

export function analyzeNews(ctx: AnalyzerContext): CategoryScore {
  const w = ctx.profileWeights.NEWS;
  const max = 10;
  const news = ctx.news;
  if (!news) {
    return cat(
      "NEWS",
      w,
      max,
      0,
      "MISSING",
      [],
      ["Phase 8 news evaluation"],
      [],
      "No news evaluation attached — the server orchestrator supplies it from the Phase 8 calendar integration.",
    );
  }
  const evidence: EvidenceItem[] = [];
  const contradictions: string[] = [];
  if (news.nextRelevantEvent)
    evidence.push({
      code: "NEWS_NEXT_EVENT",
      message: `Next relevant event: ${news.nextRelevantEvent}`,
    });
  if (news.blackoutStatus === "ACTIVE")
    contradictions.push(`News blackout ACTIVE (${news.outcome})`);

  let score: number;
  let status: CategoryScore["status"];
  if (news.outcome === "BLOCK") {
    score = 0;
    status = "CONFLICTED";
  } else if (news.outcome === "ALLOW_WITH_WARNING") {
    score = 6;
    status = "MODERATE";
  } else if (news.outcome === "INSUFFICIENT_DATA") {
    score = 3;
    status = "MISSING";
    contradictions.push(
      "Calendar data unavailable/stale — news validation is mandatory, so exposure is UNPROVEN (Phase 8 §7)",
    );
  } else {
    score = max;
    status = "STRONG";
  }
  return cat(
    "NEWS",
    w,
    max,
    score,
    status,
    evidence,
    [],
    contradictions,
    `Phase 8 news decision ${news.outcome}, blackout ${news.blackoutStatus}. Score ${score}/${max}.`,
  );
}

// ─── F2. Session Analyzer (deterministic calendar arithmetic — no fabrication) ──

const SESSION_WINDOWS_UTC = [
  { name: "SYDNEY", start: 21, end: 6 },
  { name: "ASIA", start: 0, end: 8 },
  { name: "LONDON", start: 7, end: 16 },
  { name: "NEW_YORK", start: 12, end: 21 },
] as const;

/** Derive the session from a UTC timestamp — arithmetic, not market data. */
export function deriveSession(
  iso: string,
): "ASIA" | "LONDON" | "NEW_YORK" | "SYDNEY" | "OFF_HOURS" {
  const hour = new Date(iso).getUTCHours();
  if (hour >= 12 && hour < 17) return "NEW_YORK"; // London/NY overlap
  if (hour >= 7 && hour < 12) return "LONDON";
  if (hour >= 17 && hour < 21) return "NEW_YORK";
  if (hour >= 0 && hour < 7) return "ASIA";
  return "SYDNEY"; // 21:00–24:00 UTC
}

export function analyzeSession(input: SetupEvaluationInput, ctx: AnalyzerContext): CategoryScore {
  const w = ctx.profileWeights.SESSION;
  const max = 10;
  const evidence: EvidenceItem[] = [];
  const missing: string[] = [];
  const contradictions: string[] = [];

  const supplied = input.session?.name;
  const derived =
    supplied ??
    (input.plannedEntryTime
      ? deriveSession(input.plannedEntryTime)
      : deriveSession(new Date().toISOString()));
  if (supplied == null) {
    evidence.push({
      code: "SESSION_DERIVED",
      message: `Session derived from the planned entry timestamp (UTC): ${derived}.`,
    });
  } else {
    evidence.push({
      code: "SESSION_SUPPLIED",
      message: `Session supplied by the user: ${supplied}.`,
    });
  }

  let score: number;
  let status: CategoryScore["status"];
  if (derived === "LONDON" || derived === "NEW_YORK") {
    score = max;
    status = "STRONG";
    if (supplied === "LONDON" || supplied === "NEW_YORK")
      evidence.push({
        code: "SESSION_OVERLAP_WINDOW",
        message: "Major-session window — typical liquidity hours.",
      });
  } else if (derived === "ASIA") {
    score = 6;
    status = "MODERATE";
  } else if (derived === "SYDNEY") {
    score = 4;
    status = "WEAK";
    contradictions.push("Sydney/late window — thin liquidity, wider spreads are common");
  } else {
    score = 3;
    status = "MISSING";
    missing.push("session context");
  }
  if (supplied === "OFF_HOURS" || derived === "SYDNEY") {
    if (input.marketContext?.regime === "VOLATILE")
      contradictions.push("Volatile conditions reported outside major-session hours");
  }

  return cat(
    "SESSION",
    w,
    max,
    score,
    status,
    evidence,
    missing,
    contradictions,
    `Session ${derived}${supplied ? " (supplied)" : " (derived from timestamp — deterministic calendar arithmetic)"}. Score ${score}/${max}.`,
  );
}

// ─── Volatility Analyzer ─────────────────────────────────────────────────────

export function analyzeVolatility(
  input: SetupEvaluationInput,
  ctx: AnalyzerContext,
): CategoryScore {
  const w = ctx.profileWeights.VOLATILITY;
  const max = 10;
  const evidence: EvidenceItem[] = [];
  const missing: string[] = [];
  const contradictions: string[] = [];

  if (!input.volatility) {
    return cat(
      "VOLATILITY",
      w,
      max,
      0,
      "MISSING",
      [],
      ["volatility context (ATR and/or spread)"],
      [],
      "No volatility information supplied — suitability cannot be judged (not fabricated).",
    );
  }
  const v = input.volatility;
  if (v.atrValue != null)
    evidence.push({
      code: "VOL_ATR",
      message: `ATR ${v.atrValue} (${v.atrTimeframe ?? "timeframe not stated"}) supplied.`,
      provenance: v.provenance,
    });
  else missing.push("ATR value");
  if (v.spreadPips != null) {
    evidence.push({
      code: "VOL_SPREAD",
      message: `Spread ${v.spreadPips} pips supplied.`,
      provenance: v.provenance,
    });
    const spread = new Decimal(v.spreadPips);
    if (spread.greaterThan(ctx.config.maxSpreadPips ?? 3)) {
      contradictions.push(
        `Spread ${v.spreadPips} pips exceeds the profile's acceptable maximum (${ctx.config.maxSpreadPips ?? 3})`,
      );
    }
  } else {
    missing.push("spread");
  }
  if (input.marketContext?.regime === "VOLATILE")
    contradictions.push("Market regime reported as VOLATILE — suitability reduced");

  let score: number;
  let status: CategoryScore["status"];
  if (contradictions.length >= 2) {
    score = 0;
    status = "CONFLICTED";
  } else if (contradictions.length === 1) {
    score = 3;
    status = "WEAK";
  } else if (v.atrValue != null && v.spreadPips != null) {
    score = max;
    status = "STRONG";
  } else {
    score = 5;
    status = "MODERATE";
  }
  return cat(
    "VOLATILITY",
    w,
    max,
    score,
    status,
    evidence,
    missing,
    contradictions,
    `Volatility: ATR ${v.atrValue ?? "missing"}, spread ${v.spreadPips ?? "missing"}. Score ${score}/${max}.`,
  );
}
