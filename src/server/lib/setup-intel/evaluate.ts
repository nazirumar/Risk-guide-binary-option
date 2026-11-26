/**
 * Phase 9 — Setup evaluation orchestrator (spec §9/§12/§14).
 *
 * Server-side ONLY: the client submits EVIDENCE, never scores. The orchestrator
 *  1. validates the request (Zod — decimal strings, bounded arrays),
 *  2. resolves the user's profile (ownership-checked) or the template default,
 *  3. runs the AUTHORITATIVE Phase 4 risk engine on the proposal,
 *  4. runs the Phase 8 news evaluation for the symbol at the planned entry time,
 *  5. derives the planner calc numbers (Phase 7 engine — risk %, size),
 *  6. runs the deterministic scoring engine,
 *  7. persists an append-only snapshot (ownership + audit) in a transaction.
 *
 * Provider/calendar failure NEVER becomes an ALLOW (§14): news INSUFFICIENT_DATA
 * is a warning-level UNPROVEN state, never silence.
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { Decimal } from "decimal.js";
import { type SetupEvaluationInput, type SetupEvaluationResult } from "@/lib/setup-intel/types";
import {
  DEFAULT_PROFILES,
  SETUP_ENGINE_VERSION,
  parseSetupProfile,
  setupProfileSchema,
} from "@/lib/setup-intel/profiles";
import { computeSetupScore } from "@/lib/setup-intel/scoring";
import type { NewsEngineSummary, RiskEngineSummary } from "@/lib/setup-intel/analyzers";
import { evaluateForexTradeRisk } from "@/server/lib/risk/forex-engine";
import { evaluateNewsRiskForInstrument } from "@/server/lib/calendar/service";
import { computePlanCalcSnapshot } from "@/server/lib/forex-planner";

// ─── Request schema (§12) ────────────────────────────────────────────────────

const decimalString = z.string().regex(/^[+-]?\d+(\.\d+)?$/, "Use a plain decimal number.");
const provenanceSchema = z.object({
  source: z.enum(["MT5", "USER", "CALENDAR", "RISK_ENGINE", "HISTORICAL"]),
  capturedAt: z
    .string()
    .refine((v) => !Number.isNaN(new Date(v).getTime()), "capturedAt must be an ISO timestamp"),
  timeframe: z.string().max(10).optional(),
  mode: z.enum(["live", "cached", "historical", "manual"]),
});

export const setupEvaluationRequestSchema = z.object({
  planId: z.string().cuid().optional().nullable(),
  tradingAccountId: z.string().cuid(),
  profileId: z.string().cuid().optional().nullable(),
  symbol: z.string().min(1).max(30),
  direction: z.enum(["LONG", "SHORT"]),
  entryPrice: decimalString,
  stopLossPrice: decimalString,
  targetPrices: z.array(decimalString).min(1).max(5),
  /** Position size for the risk proposal — from the planner calc, not guessed. */
  volumeLots: decimalString.optional().nullable(),
  plannedEntryTime: z
    .string()
    .refine((v) => !Number.isNaN(new Date(v).getTime()))
    .optional()
    .nullable(),
  timeframe: z.string().max(10).optional().nullable(),
  marketContext: z
    .object({
      regime: z.enum(["TREND", "RANGE", "CONSOLIDATION", "VOLATILE", "TRANSITION", "UNKNOWN"]),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
  htfBias: z
    .object({
      direction: z.enum(["BULLISH", "BEARISH", "NEUTRAL"]),
      timeframe: z.string().min(1).max(10),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
  structure: z
    .object({
      events: z
        .array(
          z.object({
            type: z.enum(["HH", "HL", "LH", "LL", "BOS", "MSS", "CHOCH"]),
            direction: z.enum(["BULLISH", "BEARISH", "NEUTRAL"]),
            occurredAt: z.string().refine((v) => !Number.isNaN(new Date(v).getTime())),
            provenance: provenanceSchema,
          }),
        )
        .max(30),
      alignment: z.enum(["ALIGNED", "CONFLICTED", "UNKNOWN"]).optional(),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
  liquidity: z
    .object({
      events: z
        .array(
          z.object({
            type: z.enum([
              "SWEEP",
              "SWEEP_CONFIRMED",
              "EQUAL_HIGHS",
              "EQUAL_LOWS",
              "PREV_DAY_HIGH_TEST",
              "PREV_DAY_LOW_TEST",
              "PREV_WEEK_HIGH_TEST",
              "PREV_WEEK_LOW_TEST",
              "LIQUIDITY_TARGET_NEAR",
            ]),
            direction: z.enum(["BULLISH", "BEARISH", "NEUTRAL"]),
            priceLevel: decimalString.optional(),
            occurredAt: z
              .string()
              .refine((v) => !Number.isNaN(new Date(v).getTime()))
              .optional(),
            provenance: provenanceSchema,
          }),
        )
        .max(30),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
  confirmations: z
    .array(
      z.object({
        type: z.enum([
          "FVG",
          "ORDER_BLOCK",
          "BREAKER_BLOCK",
          "PREMIUM_ZONE",
          "DISCOUNT_ZONE",
          "SESSION_TIMING",
          "HTF_ALIGNMENT",
          "SIGNAL_CONFIRMATION",
        ]),
        direction: z.enum(["BULLISH", "BEARISH", "NEUTRAL"]),
        note: z.string().max(200).optional(),
        provenance: provenanceSchema,
      }),
    )
    .max(15)
    .optional()
    .nullable(),
  session: z
    .object({
      name: z.enum(["ASIA", "LONDON", "NEW_YORK", "SYDNEY", "OFF_HOURS", "UNKNOWN"]),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
  volatility: z
    .object({
      atrValue: decimalString.optional(),
      atrTimeframe: z.string().max(10).optional(),
      spreadPips: decimalString.optional(),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
  rangeContext: z
    .object({
      swingHigh: decimalString.optional(),
      swingLow: decimalString.optional(),
      provenance: provenanceSchema,
    })
    .optional()
    .nullable(),
});

const tryDecimal = (v: string): Decimal | null => {
  try {
    return new Decimal(v);
  } catch {
    return null; // invalid formats are reported by the field schemas themselves
  }
};

export const setupEvaluationRequestSchemaWithGeometry = setupEvaluationRequestSchema
  .refine(
    (r) => {
      const e = tryDecimal(r.entryPrice);
      const s = tryDecimal(r.stopLossPrice);
      return e == null || s == null || !e.equals(s);
    },
    {
      message:
        "Entry and stop-loss must be different prices — degenerate geometry cannot be risk-assessed.",
    },
  )
  .refine(
    (r) =>
      r.targetPrices.every((t) => {
        const tp = tryDecimal(t);
        const e = tryDecimal(r.entryPrice);
        return tp == null || e == null || !tp.equals(e);
      }),
    { message: "Targets must differ from the entry price." },
  );

export type SetupEvaluationRequest = z.output<typeof setupEvaluationRequestSchemaWithGeometry>;

// ─── Orchestration ───────────────────────────────────────────────────────────

export interface EvaluateSetupOutcome {
  ok: true;
  evaluationId: string;
  result: SetupEvaluationResult;
}
export interface EvaluateSetupFailure {
  ok: false;
  code: "VALIDATION" | "PROFILE_NOT_FOUND" | "ACCOUNT_NOT_FOUND" | "RATE_LIMIT" | "PLAN_NOT_FOUND";
  message: string;
}

/**
 * Run a full evaluation. Persisted as an append-only snapshot (§11) with
 * ownership + audit. Identical (request, profile, now) → identical scores.
 */
export async function runSetupEvaluation(
  userId: string,
  rawRequest: unknown,
): Promise<EvaluateSetupOutcome | EvaluateSetupFailure> {
  const parsed = setupEvaluationRequestSchemaWithGeometry.safeParse(rawRequest);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION",
      message: parsed.error.issues[0]?.message ?? "Invalid evaluation request.",
    };
  }
  const req = parsed.data;
  const now = req.plannedEntryTime ? new Date(req.plannedEntryTime) : new Date();

  // Profile: ownership-checked, else the balanced default template (§6).
  let profile: ReturnType<typeof parseSetupProfile>;
  let profileRowId: string | null = null;
  if (req.profileId) {
    const row = await db.setupEvalProfile.findFirst({
      where: { id: req.profileId, userId, isArchived: false },
    });
    if (!row)
      return { ok: false, code: "PROFILE_NOT_FOUND", message: "Profile not found (or not yours)." };
    profile = parseSetupProfile({
      name: row.name,
      strategyType: row.strategyType,
      weights: row.weights,
      config: row.config,
    });
    profileRowId = row.id;
  } else {
    profile = DEFAULT_PROFILES[0];
  }

  // Account ownership (§14).
  const account = await db.tradingAccount.findFirst({
    where: { id: req.tradingAccountId, userId },
    select: { id: true, userId: true },
  });
  if (!account)
    return {
      ok: false,
      code: "ACCOUNT_NOT_FOUND",
      message: "Trading account not found (or not yours).",
    };

  // Optional plan linkage (§9 step 15) — ownership-checked. The plan's OWN
  // calc columns (riskPercent/plannedRR) are the display context.
  let planVolume: string | null = null;
  let planRiskPercent: number | null = null;
  if (req.planId) {
    const plan = await db.tradePlan.findFirst({ where: { id: req.planId, userId } });
    if (!plan)
      return { ok: false, code: "PLAN_NOT_FOUND", message: "Trade plan not found (or not yours)." };
    planVolume = plan.plannedVolume?.toString() ?? null;
    planRiskPercent = plan.riskPercent != null ? Number(plan.riskPercent.toString()) : null;
  }

  const volumeLots = req.volumeLots ?? planVolume ?? "0.01";

  // ── Phase 4 risk engine (authoritative) ──
  const riskRun = await evaluateForexTradeRisk(
    userId,
    req.tradingAccountId,
    {
      symbol: req.symbol,
      direction: req.direction,
      entryPrice: req.entryPrice,
      stopLossPrice: req.stopLossPrice,
      volumeLots,
      estimatedCostsPerLot: null,
    },
    { now },
  );
  let riskSummary: RiskEngineSummary;
  if (riskRun.ok) {
    const d = riskRun.decision;
    riskSummary = {
      outcome:
        d.outcome === "BLOCK"
          ? "BLOCK"
          : d.outcome === "ALLOW_WITH_WARNING"
            ? "ALLOW_WITH_WARNING"
            : "ALLOW",
      severity: d.severity,
      reasonCodes: d.reasonCodes,
      plannedRiskPercent: null,
      positionSizeLots: volumeLots,
      remainingDailyRiskPercent: null,
      marginUtilizationPercent: d.remainingRiskBudget.marginUtilizationPercent ?? null,
      violations: d.violatedRules.map((v) => ({
        code: v.code,
        action: v.action,
        message: v.message,
      })),
    };
  } else {
    riskSummary = {
      outcome: "BLOCK",
      severity: "CRITICAL",
      reasonCodes: [riskRun.code],
      plannedRiskPercent: null,
      positionSizeLots: volumeLots,
      remainingDailyRiskPercent: null,
      marginUtilizationPercent: null,
      violations: [{ code: riskRun.code, action: "BLOCK", message: riskRun.message }],
    };
  }

  // Phase 7 calc numbers (existing engine — risk % context), when computable.
  let plannedRiskPercent: number | null = planRiskPercent;
  const calcRun = await computePlanCalcSnapshot(userId, req.tradingAccountId, {
    symbol: req.symbol,
    direction: req.direction === "LONG" ? "BUY" : "SELL",
    plannedEntry: req.entryPrice,
    stopLoss: req.stopLossPrice,
    targets: req.targetPrices.map((t, i) => ({ level: i + 1, price: t })),
    plannedVolume: volumeLots,
    riskBasis: "EQUITY",
    riskPercentage: null,
    fixedCashRisk: null,
  }).catch(() => null);
  if (calcRun?.ok) {
    plannedRiskPercent =
      calcRun.calc.estimatedActualRiskPercent != null
        ? Number(calcRun.calc.estimatedActualRiskPercent.toFixed(2))
        : plannedRiskPercent;
  }
  riskSummary.plannedRiskPercent = plannedRiskPercent;

  // ── Phase 8 news evaluation (never fabricated) ──
  const newsCtx = await evaluateNewsRiskForInstrument(userId, req.symbol, now);
  const nextEvent = newsCtx.decision.relevantEvents[0];
  const newsSummary: NewsEngineSummary = {
    outcome: newsCtx.decision.outcome,
    blackoutStatus: newsCtx.decision.blackoutStatus,
    severity: newsCtx.decision.severity,
    nextRelevantEvent: nextEvent
      ? `${nextEvent.eventName} (${nextEvent.currency}, ${nextEvent.impact}) ${nextEvent.scheduledAt.slice(0, 16).replace("T", " ")}Z`
      : null,
  };

  // ── Deterministic scoring ──
  const evaluationInput: SetupEvaluationInput = {
    symbol: req.symbol,
    direction: req.direction,
    entryPrice: req.entryPrice,
    stopLossPrice: req.stopLossPrice,
    targetPrices: req.targetPrices,
    plannedEntryTime: (req.plannedEntryTime ?? now.toISOString()) as string,
    timeframe: req.timeframe ?? undefined,
    marketContext: req.marketContext ?? undefined,
    htfBias: req.htfBias ?? undefined,
    structure: req.structure ?? undefined,
    liquidity: req.liquidity ?? undefined,
    confirmations: req.confirmations ?? undefined,
    session: req.session ?? undefined,
    volatility: req.volatility ?? undefined,
    rangeContext: req.rangeContext ?? undefined,
  };
  const scored = computeSetupScore({
    evaluation: evaluationInput,
    profile,
    now,
    risk: riskSummary,
    news: newsSummary,
  });

  const result: SetupEvaluationResult = {
    symbol: req.symbol,
    direction: req.direction,
    evaluatedAt: now.toISOString(),
    engineVersion: SETUP_ENGINE_VERSION,
    categories: scored.categories,
    overallScore: Number(new Decimal(scored.weightedPercent).toDecimalPlaces(2).toString()),
    overallMax: 100,
    weightedPercent: scored.weightedPercent,
    classification: scored.classification,
    outcome: scored.outcome,
    outcomeReasons: scored.outcomeReasons,
    confluence: scored.confluence,
    dataQuality: scored.dataQuality,
    riskSummary: {
      included: true,
      outcome: riskSummary.outcome,
      severity: riskSummary.severity,
      reasonCodes: riskSummary.reasonCodes,
      plannedRiskPercent: riskSummary.plannedRiskPercent,
      positionSizeLots: riskSummary.positionSizeLots,
      plannedRewardRatio: scored.rewardRatio,
      remainingDailyRiskPercent: riskSummary.remainingDailyRiskPercent,
      marginUtilizationPercent: riskSummary.marginUtilizationPercent,
    },
    newsSummary: {
      included: true,
      outcome: newsSummary.outcome,
      blackoutStatus: newsSummary.blackoutStatus,
      nextRelevantEvent: newsSummary.nextRelevantEvent,
    },
    disclosure:
      "Deterministic decision-support scoring over explicitly supplied evidence. It never predicts profitability, never overrides the risk engine, and never fabricates market data.",
  };

  // ── Append-only snapshot (§11) in a transaction ──
  const snapshot = await db.$transaction(async (tx) => {
    const row = await tx.setupEvaluation.create({
      data: {
        userId,
        planId: req.planId ?? null,
        market: "FOREX",
        symbol: req.symbol,
        direction: req.direction,
        profileId: profileRowId,
        profileSnapshot: JSON.parse(JSON.stringify(profile)),
        engineVersion: SETUP_ENGINE_VERSION,
        categoryScores: JSON.parse(JSON.stringify(result.categories)),
        overallScore: result.overallScore,
        classification: result.classification,
        outcome: result.outcome,
        outcomeReasons: JSON.parse(JSON.stringify(result.outcomeReasons)),
        riskDecision: riskRun.ok
          ? JSON.parse(JSON.stringify(riskRun.decision))
          : JSON.parse(JSON.stringify(riskSummary)),
        newsDecision: JSON.parse(JSON.stringify(result.newsSummary)),
        dataQuality: JSON.parse(JSON.stringify(result.dataQuality)),
        confluence: JSON.parse(JSON.stringify(result.confluence)),
        evaluatedAt: now,
      },
    });
    await tx.auditLog.create({
      data: {
        userId,
        action: "SETUP_EVALUATION_RUN",
        entity: "SetupEvaluation",
        entityId: row.id,
        meta: JSON.parse(
          JSON.stringify({
            symbol: req.symbol,
            direction: req.direction,
            outcome: result.outcome,
            score: result.overallScore,
          }),
        ),
      },
    });
    return row;
  });

  return { ok: true, evaluationId: snapshot.id, result };
}
