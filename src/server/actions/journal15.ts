"use server";

/**
 * Phase 15 — Advanced Trading Journal actions (§2-§17, §19-§20).
 * Ownership + server-side validation on EVERY action; behavioral/emotional
 * records are optional + private (§5/§20); analytics never silently mix
 * account currencies (§10); coaching is deterministic-first with an AI
 * narration layer that uses verified data only (§13/§14); MT5 integration is
 * read-only + idempotent, never overwriting manual journal notes (§17).
 */
import { z } from "zod";
import Decimal from "decimal.js";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import {
  comparePlanToActual,
  type PlanSide,
  type ActualSide,
  type PlanComparisonResult,
} from "@/lib/journal/plan-vs-actual";
import {
  behaviorLogSchema,
  analyzeBehavior,
  withBehaviorContext,
  type BehavioralTrade,
  type DisciplineQuestion,
} from "@/lib/journal/behavior";
import {
  mistakeRecordSchema,
  detectMistakes,
  classifyExecutionQuality,
  EXECUTION_QUALITY_CLASSES,
  type ExecutionQualityInput,
} from "@/lib/journal/quality";
import {
  summarizePerformance,
  riskBehavior,
  executionBehavior,
  breakdown,
  rDistribution,
  equityCurve,
  type AnalyticsTrade,
  type BreakdownKey,
} from "@/lib/journal/analytics";
import {
  generateCoachingInsights,
  narrateWithAi,
  type CoachingContext,
} from "@/lib/journal/coaching";
import { getAIProvider } from "@/lib/ai/provider";
import type { Trade, ForexTradeDetail } from "@prisma/client";

const ACTION_FAIL = (message: string) => ({ ok: false as const, message });

async function ownedForexTrade(userId: string, tradeId: string) {
  return db.trade.findFirst({
    where: { id: tradeId, userId, market: "FOREX" },
    include: { forexDetail: true, tradingAccount: { select: { currency: true, name: true } } },
  });
}

type TradeWithDetail = Trade & {
  forexDetail: ForexTradeDetail;
  tradingAccount: { currency: string };
};

/** Map a Trade+Detail row to the pure-engine AnalyticsTrade shape. */
function toAnalyticsTrade(
  t: TradeWithDetail,
  extras: {
    executionQuality: string | null;
    planFollowed: boolean | null;
    mistakeTypes: string[];
    emotionalState: string | null;
  },
  accountCurrency: string,
): AnalyticsTrade {
  return {
    id: t.id,
    instrument: t.asset,
    strategyId: t.forexDetail.strategyId,
    strategyVersion: null,
    timeframe: t.timeframe,
    direction: t.forexDetail.direction === "SHORT" ? "SHORT" : "LONG",
    session: t.forexDetail.session,
    accountCurrency,
    netPnl: Number(t.profitLoss),
    grossPnl: Number(t.profitLoss) - Number(t.forexDetail.commission) - Number(t.forexDetail.swap),
    rMultiple: t.forexDetail.rMultiple != null ? Number(t.forexDetail.rMultiple) : null,
    riskAmount: t.forexDetail.riskAmount != null ? Number(t.forexDetail.riskAmount) : null,
    plannedRiskAmount:
      t.forexDetail.plannedRiskAmount != null ? Number(t.forexDetail.plannedRiskAmount) : null,
    openedAt: t.openedAt.getTime(),
    closedAt: t.closedAt?.getTime() ?? null,
    slippagePips: t.forexDetail.slippagePips,
    spreadPips: t.forexDetail.spreadPips,
    entryDeviationPct: null,
    executionQuality: extras.executionQuality,
    planFollowed: extras.planFollowed,
    mistakeTypes: extras.mistakeTypes,
    emotionalState: extras.emotionalState,
    status: t.forexDetail.status,
  };
}

// ─── §19 Dashboard + §2 trade list ───────────────────────────────────────────

export async function journalOverviewAction(raw?: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ days: z.number().int().min(1).max(365).default(30) })
    .optional()
    .safeParse(raw ?? {});
  const days = parsed.success && parsed.data ? parsed.data.days : 30;
  const since = new Date(Date.now() - days * 86_400_000);
  const trades = await db.trade.findMany({
    where: { userId, market: "FOREX", openedAt: { gte: since } },
    orderBy: { openedAt: "desc" },
    take: 400,
    include: { forexDetail: true, tradingAccount: { select: { currency: true, name: true } } },
  });
  const [reviews, mistakes, insights, accounts] = await Promise.all([
    db.journalTradeReview.count({ where: { userId, status: "COMPLETED" } }),
    db.journalMistake.groupBy({
      by: ["type"],
      where: { userId, day: { gte: since.toISOString().slice(0, 10) } },
      _count: true,
    }),
    db.behavioralInsight.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 6 }),
    db.tradingAccount.findMany({
      where: { userId },
      select: { id: true, name: true, currency: true },
    }),
  ]);
  const pending = trades.filter((t) => t.forexDetail?.status === "CLOSED").length - reviews;
  const byCurrency = new Map<string, number>();
  for (const t of trades) {
    const c = t.tradingAccount.currency;
    byCurrency.set(c, (byCurrency.get(c) ?? 0) + Number(t.profitLoss));
  }
  return {
    ok: true as const,
    window: { days },
    totals: {
      trades: trades.length,
      closed: trades.filter((t) => t.forexDetail?.status === "CLOSED").length,
      netPnlByCurrency: Object.fromEntries(
        [...byCurrency.entries()].map(([c, v]) => [c, Math.round(v * 100) / 100]),
      ),
      completedReviews: reviews,
      pendingReviews: Math.max(0, pending),
      currencyMismatch: byCurrency.size > 1,
    },
    recentTrades: trades.slice(0, 12).map((t) => ({
      id: t.id,
      asset: t.asset,
      direction: t.forexDetail?.direction,
      openedAt: t.openedAt.toISOString(),
      status: t.forexDetail?.status ?? "OPEN",
      netPnl: Number(t.profitLoss),
      account: t.tradingAccount.name,
      currency: t.tradingAccount.currency,
      hasReview: false, // filled client-side via reviewIds when needed
      source: t.source ?? "MANUAL",
    })),
    topMistakes: mistakes
      .sort((a, b) => b._count - a._count)
      .slice(0, 6)
      .map((m) => ({ type: m.type, count: m._count })),
    insights: insights.map((i) => ({
      id: i.id,
      title: i.title,
      evidence: i.evidence,
      createdAt: i.createdAt.toISOString(),
      aiUsed: i.aiUsed,
    })),
    accounts,
  };
}

// ─── §2/§3 Trade detail + review workspace ──────────────────────────────────

export async function getJournalTradeAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ tradeId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const trade = await ownedForexTrade(userId, parsed.data.tradeId);
  if (!trade || !trade.forexDetail) return ACTION_FAIL("Forex trade not found (or not yours).");
  const [review, attachments, mistakes, behavior, corrections, eqSnapshot, plan] =
    await Promise.all([
      db.journalTradeReview.findUnique({ where: { tradeId: trade.id } }),
      db.tradeAttachment.findMany({ where: { tradeId: trade.id }, orderBy: { createdAt: "asc" } }),
      db.journalMistake.findMany({ where: { tradeId: trade.id } }),
      db.journalBehaviorLog.findMany({
        where: { tradeId: trade.id },
        orderBy: { createdAt: "asc" },
      }),
      db.journalTradeCorrection.findMany({
        where: { tradeId: trade.id },
        orderBy: { createdAt: "desc" },
      }),
      db.executionQualitySnapshot.findUnique({ where: { tradeId: trade.id } }),
      // Most recent TradePlan for this account+symbol opened before the trade (§4 link).
      db.tradePlan.findFirst({
        where: { userId, symbol: trade.asset, createdAt: { lte: trade.openedAt } },
        orderBy: { createdAt: "desc" },
      }),
    ]);
  const d = trade.forexDetail;
  let planComparison: PlanComparisonResult | null = null;
  if (plan) {
    const planSide: PlanSide = {
      plannedEntry: Number(plan.plannedEntry),
      plannedStop: plan.stopLoss != null ? Number(plan.stopLoss) : null,
      plannedTarget: null, // TradePlanTarget rows exist; compare the primary target below
      plannedRiskAmount: plan.riskAmount != null ? Number(plan.riskAmount) : null,
      plannedRiskPct: plan.riskPercent != null ? Number(plan.riskPercent) : null,
      plannedVolume: plan.plannedVolume != null ? Number(plan.plannedVolume) : null,
      plannedDirection: plan.direction === "SELL" ? "SHORT" : "LONG",
      plannedSession: plan.session ?? null,
      plannedStrategyId: null,
    };
    const target = await db.tradePlanTarget.findFirst({
      where: { planId: plan.id },
      orderBy: { level: "asc" },
    });
    if (target) planSide.plannedTarget = Number(target.price);
    const actualSide: ActualSide = {
      actualEntry: Number(d.entryPrice),
      actualStop: d.stopLoss != null ? Number(d.stopLoss) : null,
      actualTarget: d.takeProfit != null ? Number(d.takeProfit) : null,
      actualRiskAmount: d.riskAmount != null ? Number(d.riskAmount) : null,
      actualRiskPct: d.plannedRiskPct != null ? Number(d.plannedRiskPct) : null,
      actualVolume: Number(d.volumeLots),
      actualDirection: d.direction === "SHORT" ? "SHORT" : "LONG",
      actualSession: d.session,
      actualStrategyId: d.strategyId,
      closedAt: trade.closedAt?.getTime() ?? null,
      realizedR: d.rMultiple != null ? Number(d.rMultiple) : null,
    };
    planComparison = comparePlanToActual(planSide, actualSide);
  }
  return {
    ok: true as const,
    trade: {
      id: trade.id,
      asset: trade.asset,
      direction: d.direction,
      status: d.status,
      volumeLots: Number(d.volumeLots),
      entryPrice: Number(d.entryPrice),
      exitPrice: d.exitPrice != null ? Number(d.exitPrice) : null,
      stopLoss: d.stopLoss != null ? Number(d.stopLoss) : null,
      takeProfit: d.takeProfit != null ? Number(d.takeProfit) : null,
      openedAt: trade.openedAt.toISOString(),
      exitAt: d.exitAt?.toISOString() ?? null,
      commission: Number(d.commission),
      swap: Number(d.swap),
      profitLoss: Number(trade.profitLoss),
      realizedPnl: d.realizedPnl != null ? Number(d.realizedPnl) : null,
      realizedPips: d.realizedPips,
      rMultiple: d.rMultiple != null ? Number(d.rMultiple) : null,
      riskAmount: d.riskAmount != null ? Number(d.riskAmount) : null,
      plannedRiskAmount: d.plannedRiskAmount != null ? Number(d.plannedRiskAmount) : null,
      plannedRiskPct: d.plannedRiskPct != null ? Number(d.plannedRiskPct) : null,
      plannedRR: d.plannedRR != null ? Number(d.plannedRR) : null,
      session: d.session,
      closeReason: d.closeReason,
      setupNotes: trade.setupNotes,
      tags: trade.tags,
      source: trade.source ?? "MANUAL",
      externalId: trade.externalId,
      setupQuality: d.setupQuality,
      executionQualityScore: d.executionQuality,
      disciplineScore: d.disciplineScore,
      ruleViolations: d.ruleViolations,
      lessonsLearned: d.lessonsLearned,
      reviewNotes: d.reviewNotes,
      spreadPips: d.spreadPips,
      slippagePips: d.slippagePips,
      marketRating: trade.marketRating,
      marketSession: trade.marketSession,
      emotion: trade.emotion,
      account: { name: trade.tradingAccount.name, currency: trade.tradingAccount.currency },
      strategyId: d.strategyId,
    },
    plan: plan
      ? { id: plan.id, createdAt: plan.createdAt.toISOString(), direction: plan.direction }
      : null,
    planComparison,
    review: review
      ? {
          ...review,
          createdAt: review.createdAt.toISOString(),
          updatedAt: review.updatedAt.toISOString(),
        }
      : null,
    attachments: attachments.map((a) => ({
      id: a.id,
      kind: a.kind,
      url: a.url,
      originalName: a.originalName,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      caption: a.caption,
      createdAt: a.createdAt.toISOString(),
    })),
    mistakes: mistakes.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
    behavior: behavior.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() })),
    corrections: corrections.map((c) => ({
      id: c.id,
      changedFields: c.changedFields,
      note: c.note,
      createdAt: c.createdAt.toISOString(),
    })),
    executionQuality: eqSnapshot
      ? {
          classification: eqSnapshot.classification,
          score: eqSnapshot.score,
          factors: eqSnapshot.factors,
          note: eqSnapshot.note,
        }
      : null,
  };
}

const reviewAnswersSchema = z.object({
  marketCondition: z.string().max(2000).default(""),
  tradeIdea: z.string().max(2000).default(""),
  setupMetStrategy: z.enum(["YES", "NO", "PARTLY", "UNSURE"]).default("UNSURE"),
  entryCorrect: z.enum(["YES", "NO", "PARTLY", "UNSURE"]).default("UNSURE"),
  stopRespected: z.enum(["YES", "NO", "PARTLY", "UNSURE"]).default("UNSURE"),
  targetFollowed: z.enum(["YES", "NO", "PARTLY", "UNSURE"]).default("UNSURE"),
  partialsHandled: z.enum(["YES", "NO", "NOT_APPLICABLE", "UNSURE"]).default("UNSURE"),
  deviatedFromPlan: z.boolean().default(false),
  improvements: z.string().max(2000).default(""),
  lessonRetained: z.string().max(2000).default(""),
});

export async function saveJournalReviewAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      tradeId: z.string().cuid(),
      answers: reviewAnswersSchema,
      reviewNotes: z.string().max(4000).default(""),
      disciplineScore: z.number().int().min(0).max(100).nullable().default(null),
      status: z.enum(["DRAFT", "COMPLETED"]).default("DRAFT"),
    })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid review.");
  const limit = await rateLimit(`jr-review:${userId}`, 60, 600);
  if (!limit.success) return ACTION_FAIL("Review save rate limit reached.");
  const trade = await ownedForexTrade(userId, parsed.data.tradeId);
  if (!trade) return ACTION_FAIL("Forex trade not found (or not yours).");
  const existing = await db.journalTradeReview.findUnique({ where: { tradeId: trade.id } });
  const data = {
    answers: parsed.data.answers as never,
    reviewNotes: parsed.data.reviewNotes,
    disciplineScore: parsed.data.disciplineScore,
    status: parsed.data.status,
    userId,
  };
  const review = existing
    ? await db.journalTradeReview.update({ where: { id: existing.id }, data })
    : await db.journalTradeReview.create({ data: { ...data, tradeId: trade.id } });
  revalidatePath("/app/forex-journal");
  return {
    ok: true as const,
    message: parsed.data.status === "COMPLETED" ? "Review completed." : "Draft saved.",
    reviewId: review.id,
  };
}

// ─── §5 Behavioral tracker ───────────────────────────────────────────────────

export async function saveBehaviorLogAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = behaviorLogSchema
    .extend({ tradeId: z.string().cuid().nullable().optional() })
    .safeParse(raw);
  if (!parsed.success)
    return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid behavior log.");
  const limit = await rateLimit(`jr-behavior:${userId}`, 60, 600);
  if (!limit.success) return ACTION_FAIL("Behavior log rate limit reached.");
  if (parsed.data.tradeId) {
    const trade = await ownedForexTrade(userId, parsed.data.tradeId);
    if (!trade) return ACTION_FAIL("Trade not found (or not yours).");
  }
  const log = await db.journalBehaviorLog.create({
    data: {
      userId,
      tradeId: parsed.data.tradeId ?? null,
      timing: parsed.data.timing,
      emotionalState: parsed.data.emotionalState,
      motivation: parsed.data.motivation,
      disciplineAnswers: parsed.data.disciplineAnswers as never,
      tags: parsed.data.tags,
      notes: parsed.data.notes,
      day: parsed.data.day,
    },
  });
  return { ok: true as const, message: "Behavioral entry saved (private).", logId: log.id };
}

export async function listBehaviorLogsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ days: z.number().int().min(1).max(365).default(60) }).safeParse(raw);
  const days = parsed.success ? parsed.data.days : 60;
  const since = new Date(Date.now() - days * 86_400_000);
  const logs = await db.journalBehaviorLog.findMany({
    where: { userId, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
  return {
    ok: true as const,
    logs: logs.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
    note: "Private — visible only to you.",
  };
}

// ─── §7 Mistakes ─────────────────────────────────────────────────────────────

export async function addMistakeAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = mistakeRecordSchema.safeParse(raw);
  if (!parsed.success)
    return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid mistake record.");
  const limit = await rateLimit(`jr-mistake:${userId}`, 60, 600);
  if (!limit.success) return ACTION_FAIL("Mistake save rate limit reached.");
  if (parsed.data.tradeId) {
    const trade = await ownedForexTrade(userId, parsed.data.tradeId);
    if (!trade) return ACTION_FAIL("Trade not found (or not yours).");
  }
  const category =
    parsed.data.category ??
    (["RISK", "ENTRY", "EXIT", "DISCIPLINE"].includes(parsed.data.type)
      ? parsed.data.type
      : "CUSTOM");
  const rec = await db.journalMistake.create({
    data: {
      userId,
      tradeId: parsed.data.tradeId ?? null,
      type: parsed.data.type.toUpperCase().slice(0, 60),
      category: ["RISK", "ENTRY", "EXIT", "DISCIPLINE"].includes(category) ? category : "CUSTOM",
      source: parsed.data.source,
      evidence: parsed.data.evidence,
      notes: parsed.data.notes,
      day: parsed.data.day,
    },
  });
  return { ok: true as const, message: "Mistake recorded.", mistakeId: rec.id };
}

export async function autoDetectMistakesAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ tradeId: z.string().cuid(), persist: z.boolean().default(true) })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const trade = await ownedForexTrade(userId, parsed.data.tradeId);
  if (!trade || !trade.forexDetail) return ACTION_FAIL("Forex trade not found (or not yours).");
  const d = trade.forexDetail;
  // Objective evidence: existing AUTO mistakes for deviations + rulebook + risk events.
  const [rulebook, eqSnap, behavior] = await Promise.all([
    db.tradingRulebook.findUnique({ where: { userId } }),
    db.executionQualitySnapshot.findUnique({ where: { tradeId: trade.id } }),
    db.journalBehaviorLog.findFirst({
      where: { tradeId: trade.id },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const deviationCodes =
    (eqSnap?.factors as { deviationCodes?: string[] } | null)?.deviationCodes ?? [];
  const dayIso = trade.openedAt.toISOString().slice(0, 10);
  const tradesThatDay = await db.trade.count({
    where: {
      userId,
      market: "FOREX",
      openedAt: { gte: new Date(`${dayIso}T00:00:00Z`), lt: new Date(`${dayIso}T23:59:59Z`) },
    },
  });
  const detected = detectMistakes({
    deviationCodes,
    plannedRiskAmount: d.plannedRiskAmount != null ? Number(d.plannedRiskAmount) : null,
    actualRiskAmount: d.riskAmount != null ? Number(d.riskAmount) : null,
    dailyLossViolation: trade.ignoredAvoidWarning,
    sessionAllowed:
      rulebook && rulebook.preferredSessions.length > 0
        ? d.session
          ? rulebook.preferredSessions.includes(d.session)
          : null
        : null,
    newsBlackout: trade.marketDataMissing ? null : false, // news blackout requires calendar context; conservative default
    maxTradesPerDay: rulebook?.maxTradesPerDay ?? null,
    tradesTakenThatDay: tradesThatDay,
    motivation: behavior?.motivation ?? null,
  });
  if (parsed.data.persist && detected.length > 0) {
    const existing = await db.journalMistake.findMany({
      where: { tradeId: trade.id, source: "AUTO" },
    });
    const have = new Set(existing.map((m) => m.type));
    for (const m of detected) {
      if (have.has(m.type)) continue;
      await db.journalMistake.create({
        data: {
          userId,
          tradeId: trade.id,
          type: m.type,
          category: m.category,
          source: "AUTO",
          evidence: m.evidence,
          day: dayIso,
        },
      });
    }
  }
  return {
    ok: true as const,
    detected,
    persisted: parsed.data.persist && detected.length > 0,
    note: "AUTO rules fire only on objective recorded evidence (§7) — manual declarations are separate.",
  };
}

// ─── §8 Execution quality ────────────────────────────────────────────────────

export async function classifyTradeExecutionAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ tradeId: z.string().cuid(), persist: z.boolean().default(true) })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const trade = await ownedForexTrade(userId, parsed.data.tradeId);
  if (!trade || !trade.forexDetail) return ACTION_FAIL("Forex trade not found (or not yours).");
  const d = trade.forexDetail;
  const detail = await getJournalTradeAction({ tradeId: trade.id });
  const comparison: PlanComparisonResult | null = detail.ok
    ? ((detail as { planComparison?: PlanComparisonResult | null }).planComparison ?? null)
    : null;
  const input: ExecutionQualityInput = {
    entryDeviationPct: comparison?.entryDeviationPct ?? null,
    exitDeviationPct:
      comparison?.deviations.find((x) => x.field === "takeProfit")?.magnitudePct ?? null,
    slippagePips: d.slippagePips,
    spreadPips: d.spreadPips,
    typicalSpreadPips: null, // symbol baseline wired via Instrument specs when available
    stopLossCompliant: comparison
      ? !comparison.deviations.some((x) => x.code === "NO_STOP" || x.code === "STOP_WIDENED")
      : null,
    takeProfitCompliant: comparison
      ? !comparison.deviations.some((x) => x.code === "TARGET_MISSED_BEFORE_CLOSE")
      : null,
    sizeCompliant:
      comparison?.riskDeviationPct != null ? Math.abs(comparison.riskDeviationPct) <= 5 : null,
    planAdherenceScore: comparison?.planAdherenceScore ?? null,
    planFollowed: comparison
      ? comparison.planAdherenceScore != null
        ? comparison.planAdherenceScore >= 85
        : null
      : null,
  };
  const result = classifyExecutionQuality(input);
  if (parsed.data.persist) {
    await db.executionQualitySnapshot.upsert({
      where: { tradeId: trade.id },
      create: {
        userId,
        tradeId: trade.id,
        classification: result.classification,
        score: result.score,
        factors: {
          ...result.factors,
          deviationCodes: comparison?.deviations.map((x) => x.code) ?? [],
        } as never,
        note: result.note,
      },
      update: {
        classification: result.classification,
        score: result.score,
        factors: {
          ...result.factors,
          deviationCodes: comparison?.deviations.map((x) => x.code) ?? [],
        } as never,
        note: result.note,
      },
    });
    await autoDetectMistakesAction({ tradeId: trade.id, persist: true });
  }
  return {
    ok: true as const,
    classification: result.classification,
    score: result.score,
    factors: result.factors,
    note: result.note,
  };
}

// ─── §9/§10 Analytics + breakdown ────────────────────────────────────────────

const analyticsFilterSchema = z.object({
  days: z.number().int().min(1).max(365).default(30),
  accountId: z.string().cuid().optional(),
  instrument: z.string().max(20).optional(),
  strategyId: z.string().cuid().optional(),
  direction: z.enum(["LONG", "SHORT"]).optional(),
  session: z.string().max(30).optional(),
  emotionalState: z.string().max(30).optional(),
  mistakeType: z.string().max(60).optional(),
  executionQuality: z.enum(EXECUTION_QUALITY_CLASSES).optional(),
  planAdherence: z.enum(["followed", "deviated"]).optional(),
});

export async function journalAnalyticsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = analyticsFilterSchema.safeParse(raw ?? {});
  if (!parsed.success) return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid filters.");
  const f = parsed.data;
  const since = new Date(Date.now() - f.days * 86_400_000);
  const trades = await db.trade.findMany({
    where: {
      userId,
      market: "FOREX",
      openedAt: { gte: since },
      ...(f.accountId ? { tradingAccountId: f.accountId } : {}),
      ...(f.instrument ? { asset: f.instrument } : {}),
      ...(f.direction ? {} : {}),
    },
    orderBy: { openedAt: "asc" },
    take: 800,
    include: {
      forexDetail: true,
      tradingAccount: { select: { currency: true } },
      strategy: { select: { id: true } },
    },
  });
  const [mistakes, behaviorLogs, snapshots] = await Promise.all([
    db.journalMistake.findMany({
      where: { userId, day: { gte: since.toISOString().slice(0, 10) } },
      select: { tradeId: true, type: true },
    }),
    db.journalBehaviorLog.findMany({
      where: { userId, createdAt: { gte: since } },
      select: { tradeId: true, emotionalState: true },
    }),
    db.executionQualitySnapshot.findMany({
      where: { userId },
      select: { tradeId: true, classification: true },
    }),
  ]);
  const mistakeByTrade = new Map<string, string[]>();
  for (const m of mistakes)
    if (m.tradeId)
      mistakeByTrade.set(m.tradeId, [...(mistakeByTrade.get(m.tradeId) ?? []), m.type]);
  const emotionByTrade = new Map<string, string>();
  for (const b of behaviorLogs)
    if (b.tradeId && b.emotionalState) emotionByTrade.set(b.tradeId, b.emotionalState);
  const qualityByTrade = new Map(snapshots.map((s) => [s.tradeId, s.classification]));
  const reviewDrafts = await db.journalTradeReview.findMany({
    where: { userId },
    select: { tradeId: true, answers: true },
  });
  const followedByTrade = new Map(
    reviewDrafts.map((r) => {
      const answers = r.answers as { deviatedFromPlan?: boolean };
      return [
        r.tradeId,
        answers.deviatedFromPlan === true
          ? false
          : answers.deviatedFromPlan === false
            ? true
            : null,
      ];
    }),
  );
  const analytics: AnalyticsTrade[] = [];
  for (const t of trades) {
    if (!t.forexDetail) continue;
    const tTyped = t as TradeWithDetail;
    if (f.strategyId && t.forexDetail.strategyId !== f.strategyId) continue;
    if (f.session && t.forexDetail.session !== f.session) continue;
    const extras = {
      executionQuality: qualityByTrade.get(t.id) ?? null,
      planFollowed: followedByTrade.get(t.id) ?? null,
      mistakeTypes: mistakeByTrade.get(t.id) ?? [],
      emotionalState: emotionByTrade.get(t.id) ?? null,
    };
    const at = toAnalyticsTrade(tTyped, extras, t.tradingAccount.currency);
    if (f.executionQuality && at.executionQuality !== f.executionQuality) continue;
    if (f.planAdherence && at.planFollowed !== (f.planAdherence === "followed")) continue;
    if (f.mistakeType && !at.mistakeTypes.includes(f.mistakeType)) continue;
    if (f.emotionalState && at.emotionalState !== f.emotionalState) continue;
    analytics.push(at);
  }
  const currencies = [...new Set(analytics.map((t) => t.accountCurrency))];
  const summary = summarizePerformance(analytics);
  const filterKeys: BreakdownKey[] = [
    "instrument",
    "strategy",
    "session",
    "direction",
    "dayOfWeek",
    "timeOfDay",
    "emotionalState",
    "executionQuality",
    "planAdherence",
  ];
  const breakdowns = Object.fromEntries(filterKeys.map((k) => [k, breakdown(analytics, k)]));
  const mistakeCounts: Record<string, number> = {};
  for (const m of mistakes) mistakeCounts[m.type] = (mistakeCounts[m.type] ?? 0) + 1;
  return {
    ok: true as const,
    summary,
    risk: riskBehavior(analytics),
    execution: executionBehavior(analytics),
    breakdowns,
    rDistribution: rDistribution(analytics),
    currencies,
    currencyWarning:
      currencies.length > 1
        ? `Mixed account currencies (${currencies.join(", ")}) — per-account equity curves are NOT combined; filter by account.`
        : null,
    mistakeCounts,
    equity: currencies.length === 1 && f.accountId ? equityCurve(analytics, 10000) : null,
    note: "Statistics handle empty datasets and small samples explicitly; reliability is reported per row (§9).",
  };
}

// ─── §6 Behavioral analytics ─────────────────────────────────────────────────

export async function behavioralAnalyticsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ days: z.number().int().min(7).max(365).default(90) })
    .safeParse(raw ?? {});
  const days = parsed.success ? parsed.data.days : 90;
  const since = new Date(Date.now() - days * 86_400_000);
  const [logs, trades] = await Promise.all([
    db.journalBehaviorLog.findMany({
      where: { userId, createdAt: { gte: since }, tradeId: { not: null } },
      orderBy: { createdAt: "asc" },
      take: 500,
    }),
    db.trade.findMany({
      where: { userId, market: "FOREX", openedAt: { gte: since } },
      include: { forexDetail: true },
      orderBy: { openedAt: "asc" },
      take: 800,
    }),
  ]);
  const pnlByTrade = new Map(
    trades.map((t) => [
      t.id,
      {
        pnl: Number(t.profitLoss),
        r: t.forexDetail?.rMultiple != null ? Number(t.forexDetail.rMultiple) : null,
        openedAt: t.openedAt.getTime(),
        closedAt: t.closedAt?.getTime() ?? null,
        session: t.forexDetail?.session ?? null,
      },
    ]),
  );
  // Ledger enrichment: streaks/day-index from the CHRONOLOGICAL trade ledger.
  const ledgerRows = trades.map((t) => ({
    tradeId: t.id,
    netPnl: Number(t.profitLoss),
    entryTime: t.openedAt.getTime(),
  }));
  const ctx = withBehaviorContext(ledgerRows);
  const ctxByTrade = new Map(ctx.map((c) => [c.tradeId, c]));
  const behavioral: BehavioralTrade[] = logs.map((l) => {
    const t = l.tradeId ? pnlByTrade.get(l.tradeId) : undefined;
    const c = l.tradeId ? ctxByTrade.get(l.tradeId) : undefined;
    return {
      tradeId: l.tradeId,
      emotionalState: (l.emotionalState as BehavioralTrade["emotionalState"]) ?? null,
      motivation: (l.motivation as BehavioralTrade["motivation"]) ?? null,
      disciplineAnswers:
        (l.disciplineAnswers as Partial<Record<DisciplineQuestion, boolean | "UNSURE">>) ?? {},
      netPnl: t?.pnl ?? null,
      rMultiple: t?.r ?? null,
      holdingMs: t && t.closedAt ? t.closedAt - t.openedAt : null,
      consecutiveLossesBefore: c?.consecutiveLossesBefore ?? 0,
      consecutiveWinsBefore: c?.consecutiveWinsBefore ?? 0,
      dayTradeIndex: c?.dayTradeIndex ?? 0,
      session: t?.session ?? null,
      entryTime: t?.openedAt ?? l.createdAt.getTime(),
    };
  });
  const result = analyzeBehavior(behavioral);
  return {
    ok: true as const,
    days,
    result,
    sampleSize: behavioral.filter((b) => b.tradeId != null).length,
  };
}

// ─── §11 Daily/weekly/monthly reviews + templates ────────────────────────────

const preMarketSchema = z.object({
  bias: z.string().max(1000).default(""),
  keyLevels: z.string().max(1000).default(""),
  instruments: z.array(z.string().max(20)).max(12).default([]),
  economicEvents: z.string().max(1000).default(""),
  sessions: z.array(z.string().max(20)).max(4).default([]),
  maxDailyRisk: z.number().min(0).max(100).nullable().default(null),
  maxTrades: z.number().int().min(0).max(100).nullable().default(null),
  strategyFocus: z.string().max(500).default(""),
  readiness: z.enum(["READY", "PARTIAL", "NOT_READY"]).default("READY"),
});
const endReviewSchema = z.object({
  plansFollowed: z.string().max(2000).default(""),
  mistakesMade: z.string().max(2000).default(""),
  bestDecision: z.string().max(1000).default(""),
  worstDecision: z.string().max(1000).default(""),
  lessonsLearned: z.string().max(2000).default(""),
  riskLimitCompliance: z.enum(["YES", "NO", "PARTLY"]).default("YES"),
  overallAssessment: z.enum(["GREAT", "GOOD", "NEUTRAL", "POOR", "TERRIBLE"]).default("NEUTRAL"),
});

export async function savePeriodReviewAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      kind: z.enum(["DAILY", "WEEKLY", "MONTHLY"]),
      periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      status: z.enum(["DRAFT", "COMPLETED"]).default("DRAFT"),
      preMarket: preMarketSchema.optional(),
      endReview: endReviewSchema.optional(),
      templateId: z.string().cuid().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid review.");
  const limit = await rateLimit(`jr-period:${userId}`, 40, 600);
  if (!limit.success) return ACTION_FAIL("Review save rate limit reached.");
  const data = {
    status: parsed.data.status,
    preMarket: (parsed.data.preMarket ?? undefined) as never,
    endReview: (parsed.data.endReview ?? undefined) as never,
    templateId: parsed.data.templateId ?? null,
  };
  const rec = await db.tradingReviewRecord.upsert({
    where: {
      userId_kind_periodStart: {
        userId,
        kind: parsed.data.kind,
        periodStart: parsed.data.periodStart,
      },
    },
    create: {
      userId,
      kind: parsed.data.kind,
      periodStart: parsed.data.periodStart,
      periodEnd: parsed.data.periodEnd,
      ...data,
    },
    update: { ...data, periodEnd: parsed.data.periodEnd },
  });
  revalidatePath("/app/forex-journal/daily-review");
  return {
    ok: true as const,
    message: `${parsed.data.kind} review ${parsed.data.status === "COMPLETED" ? "completed" : "draft saved"}.`,
    recordId: rec.id,
  };
}

export async function listPeriodReviewsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      kind: z.enum(["DAILY", "WEEKLY", "MONTHLY"]).optional(),
      limit: z.number().int().min(1).max(120).default(30),
    })
    .safeParse(raw ?? {});
  const recs = await db.tradingReviewRecord.findMany({
    where: { userId, ...(parsed.success && parsed.data?.kind ? { kind: parsed.data.kind } : {}) },
    orderBy: { periodStart: "desc" },
    take: parsed.success ? (parsed.data?.limit ?? 30) : 30,
  });
  const templates = await db.reviewTemplate.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
  });
  return {
    ok: true as const,
    records: recs.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
    templates: templates.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
  };
}

export async function saveReviewTemplateAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      name: z.string().min(1).max(80),
      kind: z.enum(["DAILY", "WEEKLY", "MONTHLY", "TRADE"]).default("DAILY"),
      payload: z.record(z.string(), z.unknown()),
    })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid template.");
  const limit = await rateLimit(`jr-template:${userId}`, 20, 600);
  if (!limit.success) return ACTION_FAIL("Template rate limit reached.");
  const t = await db.reviewTemplate.create({
    data: {
      userId,
      name: parsed.data.name,
      kind: parsed.data.kind,
      payload: parsed.data.payload as never,
    },
  });
  return { ok: true as const, message: "Template saved.", templateId: t.id };
}

export async function deleteReviewTemplateAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ templateId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const t = await db.reviewTemplate.findFirst({ where: { id: parsed.data.templateId, userId } });
  if (!t) return ACTION_FAIL("Template not found (or not yours).");
  await db.reviewTemplate.delete({ where: { id: t.id } });
  return { ok: true as const, message: "Template deleted." };
}

// ─── §12 Rulebook ────────────────────────────────────────────────────────────

export async function getRulebookAction() {
  const { userId } = await requireUser();
  const rulebook = await db.tradingRulebook.findUnique({
    where: { userId },
    include: { versions: { orderBy: { versionNumber: "desc" }, take: 10 } },
  });
  const riskProfile = await db.riskProfile.findFirst({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  return {
    ok: true as const,
    rulebook: rulebook
      ? {
          ...rulebook,
          createdAt: rulebook.createdAt.toISOString(),
          updatedAt: rulebook.updatedAt.toISOString(),
          versions: rulebook.versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
        }
      : null,
    linkedRiskProfile: riskProfile
      ? {
          id: riskProfile.id,
          riskPerTradePercent: Number(riskProfile.riskPerTradePercent),
          maxDailyLossPercent: Number(riskProfile.maxDailyLossPercent),
        }
      : null,
    note: "The rulebook records PERSONAL behavioral rules and reminders. Authoritative hard risk limits remain the RiskProfile risk engine (§12).",
  };
}

export async function saveRulebookAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      maxRiskPerTrade: z.number().min(0).max(100).nullable().default(null),
      maxDailyLoss: z.number().min(0).max(100).nullable().default(null),
      maxTradesPerDay: z.number().int().min(0).max(200).nullable().default(null),
      preferredSessions: z.array(z.string().max(20)).max(6).default([]),
      restrictedPeriods: z
        .array(
          z.object({
            label: z.string().max(60),
            startHourUtc: z.number().int().min(0).max(23),
            endHourUtc: z.number().int().min(0).max(23),
          }),
        )
        .max(10)
        .nullable()
        .default(null),
      minRR: z.number().min(0).max(20).nullable().default(null),
      requireConfirmation: z.boolean().default(false),
      requireHtfAlignment: z.boolean().default(false),
      requireStopLoss: z.boolean().default(true),
      requireJournalReview: z.boolean().default(false),
      linkedRiskProfileId: z.string().cuid().nullable().default(null),
      note: z.string().max(500).default(""),
    })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid rulebook.");
  const limit = await rateLimit(`jr-rulebook:${userId}`, 20, 600);
  if (!limit.success) return ACTION_FAIL("Rulebook save rate limit reached.");
  const { note, ...fields } = parsed.data;
  const existing = await db.tradingRulebook.findUnique({ where: { userId } });
  if (existing) {
    const nextVersion = existing.currentVersion + 1;
    await db.$transaction([
      db.tradingRulebook.update({
        where: { id: existing.id },
        data: {
          ...(fields as unknown as import("@prisma/client").Prisma.TradingRulebookUncheckedUpdateInput),
          currentVersion: nextVersion,
        },
      }),
      db.tradingRulebookVersion.create({
        data: {
          rulebookId: existing.id,
          versionNumber: nextVersion,
          snapshot: { ...fields, note } as never,
          note: note || null,
        },
      }),
    ]);
    revalidatePath("/app/forex-journal/rulebook");
    return { ok: true as const, message: `Rulebook updated (v${nextVersion}).` };
  }
  const created = await db.tradingRulebook.create({
    data: {
      userId,
      ...fields,
      versions: {
        create: { versionNumber: 1, snapshot: { ...fields, note } as never, note: note || null },
      },
    } as unknown as import("@prisma/client").Prisma.TradingRulebookUncheckedCreateInput,
  });
  revalidatePath("/app/forex-journal/rulebook");
  return { ok: true as const, message: "Rulebook created (v1).", rulebookId: created.id };
}

// ─── §13/§14 Coaching ────────────────────────────────────────────────────────

export async function generateInsightsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      days: z.number().int().min(7).max(365).default(30),
      narrate: z.boolean().default(true),
    })
    .safeParse(raw ?? {});
  const days = parsed.success ? (parsed.data?.days ?? 30) : 30;
  const narrate = parsed.success ? (parsed.data?.narrate ?? true) : true;
  const limit = await rateLimit(`jr-coach:${userId}`, 10, 600);
  if (!limit.success)
    return ACTION_FAIL(
      "Coaching rate limit reached — insights recompute from your journal, try again shortly.",
    );
  const analytics = await journalAnalyticsAction({ days });
  if (!analytics.ok) return ACTION_FAIL(analytics.message);
  const behavior = await behavioralAnalyticsAction({ days });
  const ctx: CoachingContext = {
    trades: [],
    behavior: behavior.ok ? behavior.result : null,
    mistakeCounts: analytics.mistakeCounts,
    rulebookSessions: [],
    rulebookMaxTradesPerDay: null,
    windowTrades: analytics.summary.closedTrades,
    periodStartIso: new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10),
    periodEndIso: new Date().toISOString().slice(0, 10),
  };
  // Rebuild the analytics trades list for the pure generator — re-query minimal fields.
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db.trade.findMany({
    where: { userId, market: "FOREX", openedAt: { gte: since } },
    include: { forexDetail: true, tradingAccount: { select: { currency: true } } },
    orderBy: { openedAt: "asc" },
    take: 800,
  });
  const snapshots = await db.executionQualitySnapshot.findMany({
    where: { userId },
    select: { tradeId: true, classification: true },
  });
  const qMap = new Map(snapshots.map((s) => [s.tradeId, s.classification]));
  const mistakes = await db.journalMistake.findMany({
    where: { userId, day: { gte: since.toISOString().slice(0, 10) } },
    select: { tradeId: true, type: true },
  });
  const mByTrade = new Map<string, string[]>();
  for (const m of mistakes)
    if (m.tradeId) mByTrade.set(m.tradeId, [...(mByTrade.get(m.tradeId) ?? []), m.type]);
  ctx.trades = rows
    .filter((t) => t.forexDetail)
    .map((t) =>
      toAnalyticsTrade(
        t as never,
        {
          executionQuality: qMap.get(t.id) ?? null,
          planFollowed: null,
          mistakeTypes: mByTrade.get(t.id) ?? [],
          emotionalState: null,
        },
        t.tradingAccount.currency,
      ),
    );
  const generated = generateCoachingInsights(ctx);
  const saved: string[] = [];
  for (const i of generated.insights) {
    const rec = await db.behavioralInsight.create({
      data: {
        userId,
        kind: "DETERMINISTIC",
        title: i.title,
        explanation: i.explanation,
        metrics: i.metrics as never,
        sampleSize: i.sampleSize,
        periodStart: ctx.periodStartIso,
        periodEnd: ctx.periodEndIso,
        evidence: i.evidence,
        suggestedAction: i.suggestedAction,
        limitations: i.limitations,
      },
    });
    saved.push(rec.id);
  }
  let narrative: {
    aiUsed: boolean;
    narrative: string;
    provider: string | null;
    disclaimer: string;
  } | null = null;
  if (narrate && generated.summary) {
    narrative = await narrateWithAi(
      () => getAIProvider(),
      generated.summary,
      generated.insights,
      behavior.ok ? behavior.result : null,
      "SUMMARY",
    );
    await db.behavioralInsight.create({
      data: {
        userId,
        kind: "AI_NARRATIVE",
        title: narrative.aiUsed ? `AI narrative (${narrative.provider})` : "Deterministic summary",
        explanation: narrative.narrative,
        metrics: { closedTrades: generated.summary.closedTrades } as never,
        sampleSize: generated.summary.closedTrades,
        periodStart: ctx.periodStartIso,
        periodEnd: ctx.periodEndIso,
        evidence: "SUGGESTIVE",
        suggestedAction: "",
        limitations: narrative.disclaimer,
        aiUsed: narrative.aiUsed,
        provider: narrative.provider,
      },
    });
  }
  revalidatePath("/app/forex-journal/coach");
  return {
    ok: true as const,
    insights: generated.insights,
    summary: generated.summary,
    note: generated.note,
    narrative,
    savedInsightIds: saved,
    aiProviderAvailable: getAIProvider() != null,
  };
}

export async function listInsightsAction() {
  const { userId } = await requireUser();
  const rows = await db.behavioralInsight.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 60,
  });
  return {
    ok: true as const,
    insights: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  };
}

// ─── §15 Weekly / monthly reports ────────────────────────────────────────────

export async function periodReportAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      kind: z.enum(["WEEKLY", "MONTHLY"]),
      anchor: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .safeParse(raw ?? { kind: "WEEKLY" });
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const kind = parsed.data.kind;
  const anchor = parsed.data.anchor ? new Date(`${parsed.data.anchor}T00:00:00Z`) : new Date();
  const end = new Date(anchor);
  if (kind === "WEEKLY") {
    const dow = (end.getUTCDay() + 6) % 7; // Monday = 0
    end.setUTCDate(end.getUTCDate() - dow); // Monday of anchor week
    end.setUTCHours(0, 0, 0, 0);
  } else {
    end.setUTCDate(1);
    end.setUTCHours(0, 0, 0, 0);
  }
  const start = new Date(end);
  if (kind === "WEEKLY") start.setUTCDate(start.getUTCDate() - 7);
  else start.setUTCMonth(start.getUTCMonth() - 1);
  const trades = await db.trade.findMany({
    where: { userId, market: "FOREX", openedAt: { gte: start, lt: end } },
    include: { forexDetail: true, tradingAccount: { select: { currency: true } } },
    orderBy: { openedAt: "asc" },
    take: 800,
  });
  const snapshots = await db.executionQualitySnapshot.findMany({
    where: { userId },
    select: { tradeId: true, classification: true },
  });
  const qMap = new Map(snapshots.map((s) => [s.tradeId, s.classification]));
  const mistakes = await db.journalMistake.findMany({
    where: {
      userId,
      day: { gte: start.toISOString().slice(0, 10), lt: end.toISOString().slice(0, 10) },
    },
  });
  const mistakeCounts: Record<string, number> = {};
  for (const m of mistakes) mistakeCounts[m.type] = (mistakeCounts[m.type] ?? 0) + 1;
  const behaviorLogs = await db.journalBehaviorLog.findMany({
    where: { userId, createdAt: { gte: start, lt: end }, tradeId: { not: null } },
    select: { tradeId: true, emotionalState: true },
  });
  const eByTrade = new Map<string, string>();
  for (const b of behaviorLogs)
    if (b.tradeId && b.emotionalState) eByTrade.set(b.tradeId, b.emotionalState);
  const analytics: AnalyticsTrade[] = trades
    .filter((t) => t.forexDetail)
    .map((t) =>
      toAnalyticsTrade(
        t as never,
        {
          executionQuality: qMap.get(t.id) ?? null,
          planFollowed: null,
          mistakeTypes: [],
          emotionalState: eByTrade.get(t.id) ?? null,
        },
        t.tradingAccount.currency,
      ),
    );
  const summary = summarizePerformance(analytics);
  const instr = breakdown(analytics, "instrument");
  const strat = breakdown(analytics, "strategy");
  const sess = breakdown(analytics, "session");
  const behavior = await behavioralAnalyticsAction({
    days: Math.max(7, Math.round((end.getTime() - start.getTime()) / 86_400_000)),
  });
  const coaching = generateCoachingInsights({
    trades: analytics,
    behavior: behavior.ok ? behavior.result : null,
    mistakeCounts,
    rulebookSessions: [],
    rulebookMaxTradesPerDay: null,
    windowTrades: summary.closedTrades,
    periodStartIso: start.toISOString().slice(0, 10),
    periodEndIso: end.toISOString().slice(0, 10),
  });
  return {
    ok: true as const,
    kind,
    period: { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) },
    summary,
    bestWorst: {
      instruments: { best: instr[0] ?? null, worst: instr[instr.length - 1] ?? null },
      strategies: { best: strat[0] ?? null, worst: strat[strat.length - 1] ?? null },
      sessions: { best: sess[0] ?? null, worst: sess[sess.length - 1] ?? null },
    },
    mistakeCounts,
    executionQuality: analytics.reduce<Record<string, number>>((acc, t) => {
      if (t.executionQuality) acc[t.executionQuality] = (acc[t.executionQuality] ?? 0) + 1;
      return acc;
    }, {}),
    behavioral: behavior.ok
      ? {
          issues: behavior.result.issues,
          discipline: behavior.result.discipline,
          byEmotion: behavior.result.byEmotion.slice(0, 5),
        }
      : null,
    coaching: { insights: coaching.insights, note: coaching.note },
    improvementObjectives: coaching.insights.slice(0, 3).map((i) => i.suggestedAction),
    currencyWarning: summary.currencyMismatch
      ? "Multiple account currencies in this period — per-currency totals only; no silent conversion."
      : null,
  };
}

// ─── §17 MT5 journal reconciliation ──────────────────────────────────────────

export async function mt5JournalReconciliationAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ days: z.number().int().min(1).max(365).default(30) })
    .safeParse(raw ?? {});
  const days = parsed.success ? (parsed.data?.days ?? 30) : 30;
  const since = new Date(Date.now() - days * 86_400_000);
  const accounts = await db.mt5Account.findMany({
    where: { userId },
    select: {
      id: true,
      mt5Login: true,
      brokerName: true,
      currency: true,
      riskGuardAccountId: true,
    },
  });
  if (accounts.length === 0)
    return ACTION_FAIL("No MT5 accounts connected — nothing to reconcile (§17).");
  // Closed TRADE deals (entryType OUT, BUY/SELL) in the window.
  const closedDeals = await db.mt5Deal.findMany({
    where: {
      userId,
      mt5AccountId: { in: accounts.map((a) => a.id) },
      entryType: "OUT",
      dealType: { in: ["BUY", "SELL"] },
      executedAt: { gte: since },
    },
    orderBy: { executedAt: "asc" },
    take: 500,
  });
  const matches: { dealTicket: string; tradeId: string }[] = [];
  const missing: {
    dealTicket: string;
    symbol: string;
    volume: number;
    profit: number;
    executedAt: string;
    mapped: boolean;
  }[] = [];
  for (const deal of closedDeals) {
    if (deal.journalTradeId) {
      matches.push({ dealTicket: deal.dealTicket, tradeId: deal.journalTradeId });
    } else {
      missing.push({
        dealTicket: deal.dealTicket,
        symbol: deal.symbol ?? "?",
        volume: Number(deal.volumeLots),
        profit: Number(deal.profit),
        executedAt: deal.executedAt.toISOString(),
        mapped: false,
      });
    }
  }
  return {
    ok: true as const,
    accounts: accounts.map((a) => ({
      id: a.id,
      login: a.mt5Login,
      broker: a.brokerName,
      currency: a.currency,
      mappedToRiskGuardAccount: a.riskGuardAccountId,
    })),
    totalClosedDeals: closedDeals.length,
    matchedCount: matches.length,
    missingCount: missing.length,
    matches,
    missing,
    note: "READ-ONLY reconciliation over the Phase 6 MT5 tables via the native journalTradeId mapping. Missing deals can be imported idempotently (source=MT5_SYNC, externalId=mt5:<ticket>; only accounts mapped to a RiskGuard account) — manual journal records and behavioral notes are never touched (§17).",
  };
}

export async function importMissingMt5TradesAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      days: z.number().int().min(1).max(365).default(30),
      maxImport: z.number().int().min(1).max(100).default(20),
    })
    .safeParse(raw ?? {});
  const days = parsed.success ? (parsed.data?.days ?? 30) : 30;
  const maxImport = parsed.success ? (parsed.data?.maxImport ?? 20) : 20;
  const limit = await rateLimit(`jr-mt5-import:${userId}`, 6, 600);
  if (!limit.success) return ACTION_FAIL("MT5 import rate limit reached.");
  const recon = await mt5JournalReconciliationAction({ days });
  if (!recon.ok) return ACTION_FAIL(recon.message);
  const missing = recon.missing.slice(0, maxImport);
  if (missing.length === 0)
    return {
      ok: true as const,
      imported: 0,
      message: "Nothing to import — journal already reconciled.",
    };
  const deals = await db.mt5Deal.findMany({
    where: { userId, dealTicket: { in: missing.map((m) => m.dealTicket) } },
  });
  const dealByTicket = new Map(deals.map((d) => [d.dealTicket, d]));
  const accounts = await db.mt5Account.findMany({
    where: { userId },
    select: { id: true, riskGuardAccountId: true, currency: true },
  });
  const acctByMt5 = new Map(accounts.filter((a) => a.riskGuardAccountId).map((a) => [a.id, a]));
  let imported = 0;
  let skippedUnmapped = 0;
  for (const m of missing) {
    const deal = dealByTicket.get(m.dealTicket);
    if (!deal) continue;
    const acct = acctByMt5.get(deal.mt5AccountId);
    if (!acct?.riskGuardAccountId) {
      skippedUnmapped++;
      continue;
    }
    // Entry leg (IN) of the same position for direction/entry price/time.
    const entry = deal.positionId
      ? await db.mt5Deal.findFirst({
          where: { userId, positionId: deal.positionId, entryType: "IN" },
          orderBy: { executedAt: "asc" },
        })
      : null;
    const direction = entry
      ? entry.dealType === "SELL"
        ? "SHORT"
        : "LONG"
      : deal.dealType === "SELL"
        ? "SHORT"
        : "LONG";
    const openedAt = entry?.executedAt ?? deal.executedAt;
    try {
      const trade = await db.trade.create({
        data: {
          userId,
          tradingAccountId: acct.riskGuardAccountId,
          market: "FOREX",
          asset: deal.symbol ?? "UNKNOWN",
          direction: "CALL",
          stake: new Decimal(0),
          payoutPercent: new Decimal(0),
          expiryMinutes: 0,
          openedAt,
          closedAt: deal.executedAt,
          result: "WIN",
          profitLoss: new Decimal(Number(deal.profit))
            .plus(Number(deal.commission))
            .plus(Number(deal.swap)),
          source: "MT5_SYNC",
          externalId: `mt5:${deal.dealTicket}`,
          forexDetail: {
            create: {
              direction,
              volumeLots: new Decimal(Number(deal.volumeLots)),
              entryPrice: new Decimal(entry?.price != null ? Number(entry.price) : 0),
              exitPrice: new Decimal(Number(deal.price ?? 0)),
              commission: new Decimal(Number(deal.commission)),
              swap: new Decimal(Number(deal.swap)),
              status: "CLOSED",
              realizedPnl: new Decimal(Number(deal.profit)),
              exitAt: deal.executedAt,
              closeReason: "MT5_SYNC",
            },
          },
        },
      });
      await db.mt5Deal.update({ where: { id: deal.id }, data: { journalTradeId: trade.id } });
      imported++;
    } catch {
      // Unique (userId, source, externalId) collision → already imported; skip.
    }
  }
  revalidatePath("/app/forex-journal");
  return {
    ok: true as const,
    imported,
    skippedUnmapped,
    message: `Imported ${imported} MT5 closed deal(s); skipped ${skippedUnmapped} from unmapped accounts (map accounts in MT5 settings). Idempotent — manual records untouched.`,
  };
}
