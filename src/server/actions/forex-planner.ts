"use server";

/**
 * Phase 7 — Forex trade planner actions (spec §3/§5/§6/§12/§13/§16).
 *
 * Security (§16): every action re-verifies ownership server-side
 * (requireUser() → scoped findFirst), never trusts client ids or client risk
 * decisions, enforces the lifecycle state machine (pure rules in
 * src/lib/forex-planner/lifecycle.ts), appends status history for every
 * transition and writes AuditLog rows for every mutation. Conversion is
 * idempotent via the unique journalTradeId. RiskGuard NEVER places orders —
 * execution is recorded manually after the trader acted in MT5.
 */
import { z } from "zod";
import Decimal from "decimal.js";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { ChecklistTemplate, ChecklistItem } from "@prisma/client";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { createNotificationIfAllowed } from "@/server/actions/notifications";
import { resolveSpecForSymbol } from "@/server/actions/forex-journal";
import {
  assertTransition,
  checklistCompletion,
  type TradePlanStatus,
  type ChecklistResultSnapshot,
} from "@/lib/forex-planner";
import { buildPlanNewsSnapshot } from "@/server/actions/forex-calendar";
import {
  computePlanCalcSnapshot,
  calcSnapshotColumns,
  validateTradePlan,
  ensureDefaultChecklistTemplate,
  serializePlannerCalc,
  listPlanMatchCandidates,
  type PlannerCalcPreview,
} from "@/server/lib/forex-planner";

export type { PlannerCalcPreview };

// ─── shared helpers ──────────────────────────────────────────────────────────

export interface PlanActionOk {
  ok: true;
  message: string;
  id?: string;
  status?: TradePlanStatus;
  journalTradeId?: string;
  riskOutcome?: string;
}
export interface PlanActionFail {
  ok: false;
  message: string;
  fieldErrors?: Record<string, string>;
  riskOutcome?: string;
}

const priceSchema = z
  .union([z.number(), z.string()])
  .refine((v) => v !== "" && Number(v) > 0, "Must be a positive price");

const optionalPrice = z
  .union([z.number(), z.string()])
  .refine((v) => v === "" || Number(v) > 0, "Must be a positive price")
  .optional()
  .nullable();

const lotSchema = z
  .union([z.number(), z.string()])
  .refine((v) => Number(v) > 0 && Number(v) <= 100000, "Volume must be a positive lot size");

const planInputSchema = z.object({
  tradingAccountId: z.string().cuid(),
  symbol: z.string().min(1).max(30),
  symbolRaw: z.string().max(60).optional().nullable(),
  direction: z.enum(["BUY", "SELL"]),
  plannedEntry: priceSchema,
  stopLoss: optionalPrice,
  targets: z
    .array(
      z.object({
        level: z.number().int().min(1).max(3),
        price: priceSchema,
        partialPercent: z.number().min(0).max(100).optional().nullable(),
      }),
    )
    .max(3)
    .optional(),
  plannedVolume: lotSchema.optional().nullable(),
  riskBasis: z.enum(["BALANCE", "EQUITY"]).default("EQUITY"),
  riskPercentage: z.number().min(0).max(100).optional().nullable(),
  fixedCashRisk: z.number().min(0).max(1_000_000).optional().nullable(),
  strategyId: z.string().cuid().optional().nullable(),
  setupType: z.string().max(80).optional().nullable(),
  setupLabel: z.string().max(80).optional().nullable(),
  timeframe: z.string().max(20).optional().nullable(),
  session: z.string().max(40).optional().nullable(),
  plannedEntryTime: z.coerce.date().optional().nullable(),
  expiresAt: z.coerce.date().optional().nullable(),
  marketBias: z.string().max(4000).optional().nullable(),
  setupRationale: z.string().max(4000).optional().nullable(),
  entryConfirmation: z.string().max(4000).optional().nullable(),
  liquidityTarget: z.string().max(4000).optional().nullable(),
  invalidationCondition: z.string().max(4000).optional().nullable(),
  notes: z.string().max(4000).optional().nullable(),
  checklistTemplateId: z.string().cuid().optional().nullable(),
  checkedItemIds: z.array(z.string().cuid()).max(100).optional(),
});

const executionSchema = z.object({
  executionStatus: z.enum(["AS_PLANNED", "MODIFIED", "NOT_EXECUTED"]),
  executedAt: z.coerce.date().optional(),
  actualEntry: priceSchema.optional(),
  actualVolume: lotSchema.optional(),
  actualStopLoss: optionalPrice,
  actualTakeProfit: optionalPrice,
  executionSpread: z.number().min(0).max(10000).optional().nullable(),
  executionNotes: z.string().max(4000).optional().nullable(),
});

function zodFail(e: z.ZodError): PlanActionFail {
  const fieldErrors: Record<string, string> = {};
  for (const issue of e.issues) {
    const key = issue.path.join(".") || "form";
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return { ok: false, message: "Validation failed.", fieldErrors };
}

function normalizeSymbol(symbol: string): string {
  return symbol.replace(/[\s/\-_.]/g, "").toUpperCase();
}

/** Ownership-scoped plan load or null. */
async function ownedPlan(userId: string, planId: string) {
  return db.tradePlan.findFirst({ where: { id: planId, userId } });
}

async function recordHistory(
  client: Prisma.TransactionClient,
  planId: string,
  userId: string,
  from: TradePlanStatus | null,
  to: TradePlanStatus,
  reason: string | null,
) {
  await client.tradePlanStatusHistory.create({
    data: { planId, userId, fromStatus: from, toStatus: to, reason },
  });
}

async function audit(
  userId: string,
  action: string,
  planId: string,
  meta: Record<string, unknown>,
) {
  await db.auditLog.create({
    data: {
      userId,
      action,
      entity: "TradePlan",
      entityId: planId,
      meta: JSON.parse(JSON.stringify(meta)),
    },
  });
}

// ─── create / update (§3/§11) ────────────────────────────────────────────────

export async function createTradePlanAction(
  input: unknown,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const limit = await rateLimit(`planner-create:${userId}`, 30, 600);
  if (!limit.success) return { ok: false, message: "Too many plan creations — try again later." };

  const parsed = planInputSchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;

  const account = await db.tradingAccount.findFirst({
    where: { id: d.tradingAccountId, userId, isArchived: false },
    select: { id: true, market: true },
  });
  if (!account) {
    return {
      ok: false,
      message: "Account not found.",
      fieldErrors: { tradingAccountId: "Unknown account." },
    };
  }
  if (account.market !== "FOREX") {
    return {
      ok: false,
      message: "The planner plans FOREX trades — select a FOREX-market account.",
      fieldErrors: { tradingAccountId: "not-forex" },
    };
  }
  const symbol = normalizeSymbol(d.symbol);
  if (d.strategyId) {
    const strategy = await db.forexStrategy.findFirst({
      where: { id: d.strategyId, userId },
      select: { id: true },
    });
    if (!strategy)
      return {
        ok: false,
        message: "Strategy not found.",
        fieldErrors: { strategyId: "Unknown strategy." },
      };
  }
  const template = await ownedTemplate(userId, d.checklistTemplateId ?? null);
  if (d.checklistTemplateId && !template) {
    return {
      ok: false,
      message: "Checklist template not found.",
      fieldErrors: { checklistTemplateId: "Unknown template." },
    };
  }

  const calc = await computePlanCalcSnapshot(userId, d.tradingAccountId, {
    symbol,
    direction: d.direction,
    plannedEntry: d.plannedEntry,
    stopLoss: d.stopLoss ?? null,
    targets: d.targets ?? [],
    plannedVolume: d.plannedVolume ?? null,
    riskBasis: d.riskBasis,
    riskPercentage: d.riskPercentage ?? null,
    fixedCashRisk: d.fixedCashRisk ?? null,
  });
  if (!calc.ok) return { ok: false, message: calc.message };

  const checklist = template ? buildSnapshot(template, d.checkedItemIds ?? []) : null;
  const calcColumns = calcSnapshotColumns(calc.calc);
  // §9: news-risk snapshot AT THE PLANNED ENTRY TIME — frozen at save.
  const news = await buildPlanNewsSnapshot(userId, symbol, d.plannedEntryTime ?? null);

  const plan = await db.tradePlan.create({
    data: {
      userId,
      tradingAccountId: d.tradingAccountId,
      symbol,
      symbolRaw: d.symbolRaw ?? d.symbol,
      direction: d.direction,
      plannedEntry: new Decimal(d.plannedEntry).toDecimalPlaces(8),
      stopLoss: d.stopLoss ? new Decimal(d.stopLoss).toDecimalPlaces(8) : null,
      targets: {
        create: (d.targets ?? []).map((t) => ({
          level: t.level,
          price: new Decimal(t.price).toDecimalPlaces(8),
          partialPercent:
            t.partialPercent != null ? new Decimal(t.partialPercent).toDecimalPlaces(2) : null,
        })),
      },
      plannedVolume:
        d.plannedVolume != null
          ? new Decimal(d.plannedVolume).toDecimalPlaces(2)
          : calc.calc.plannedVolumeUsed != null
            ? new Decimal(calc.calc.plannedVolumeUsed.toFixed(2)) // engine-sized volume persists (§4)
            : null,
      riskBasis: d.riskBasis,
      riskPercentage:
        d.riskPercentage != null ? new Decimal(d.riskPercentage).toDecimalPlaces(4) : null,
      fixedCashRisk:
        d.fixedCashRisk != null ? new Decimal(d.fixedCashRisk).toDecimalPlaces(2) : null,
      ...calcColumns,
      calcAssumptions: JSON.parse(
        JSON.stringify({
          errors: calc.calc.errors,
          warnings: calc.calc.warnings,
          assumptions: calc.calc.assumptions,
          blendBasis: calc.calc.blendBasis,
        }),
      ),
      strategyId: d.strategyId ?? null,
      setupType: d.setupType ?? null,
      setupLabel: d.setupLabel ?? null,
      timeframe: d.timeframe ?? null,
      session: d.session ?? null,
      plannedEntryTime: d.plannedEntryTime ?? null,
      expiresAt: d.expiresAt ?? null,
      marketBias: d.marketBias ?? null,
      setupRationale: d.setupRationale ?? null,
      entryConfirmation: d.entryConfirmation ?? null,
      liquidityTarget: d.liquidityTarget ?? null,
      invalidationCondition: d.invalidationCondition ?? null,
      notes: d.notes ?? null,
      checklistResults: checklist ? JSON.parse(JSON.stringify(checklist)) : undefined,
      checklistTemplateId: template?.id ?? null,
      newsRiskSnapshot: news.snapshot,
      newsEvaluatedAt: new Date(news.evaluatedAt),
      status: "DRAFT",
      statusReason: "Created as a draft.",
    },
  });
  await recordHistory(db, plan.id, userId, null, "DRAFT", "Plan created");
  await audit(userId, "TRADE_PLAN_CREATED", plan.id, { symbol, direction: d.direction });
  return { ok: true, message: "Plan saved as DRAFT.", id: plan.id, status: "DRAFT" };
}

export async function updateTradePlanAction(
  planId: string,
  input: unknown,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const parsed = planInputSchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  if (plan.status !== "DRAFT" && plan.status !== "BLOCKED") {
    return {
      ok: false,
      message: `A ${plan.status} plan cannot be edited — move it back to DRAFT first (planned values stay historical otherwise).`,
    };
  }
  if (plan.status === "BLOCKED") {
    // A blocked plan STAYS blocked until it is re-evaluated (§6) — edits never
    // lift a block, they only prepare the plan for re-validation.
    return {
      ok: false,
      message:
        "A BLOCKED plan stays blocked — correct the inputs, then re-run the risk validation to re-approve.",
      fieldErrors: { status: "blocked-no-edit" },
    };
  }

  const account = await db.tradingAccount.findFirst({
    where: { id: d.tradingAccountId, userId, isArchived: false },
    select: { id: true, market: true },
  });
  if (!account)
    return {
      ok: false,
      message: "Account not found.",
      fieldErrors: { tradingAccountId: "Unknown account." },
    };
  if (account.market !== "FOREX") {
    return {
      ok: false,
      message: "Select a FOREX-market account.",
      fieldErrors: { tradingAccountId: "not-forex" },
    };
  }
  const symbol = normalizeSymbol(d.symbol);
  if (d.strategyId) {
    const strategy = await db.forexStrategy.findFirst({
      where: { id: d.strategyId, userId },
      select: { id: true },
    });
    if (!strategy)
      return {
        ok: false,
        message: "Strategy not found.",
        fieldErrors: { strategyId: "Unknown strategy." },
      };
  }
  const template = await ownedTemplate(userId, d.checklistTemplateId ?? null);

  const calc = await computePlanCalcSnapshot(userId, d.tradingAccountId, {
    symbol,
    direction: d.direction,
    plannedEntry: d.plannedEntry,
    stopLoss: d.stopLoss ?? null,
    targets: d.targets ?? [],
    plannedVolume: d.plannedVolume ?? null,
    riskBasis: d.riskBasis,
    riskPercentage: d.riskPercentage ?? null,
    fixedCashRisk: d.fixedCashRisk ?? null,
  });
  if (!calc.ok) return { ok: false, message: calc.message };
  const calcColumns = calcSnapshotColumns(calc.calc);

  const checklist = template ? buildSnapshot(template, d.checkedItemIds ?? []) : null;
  const news = await buildPlanNewsSnapshot(userId, symbol, d.plannedEntryTime ?? null);

  await db.$transaction(async (tx) => {
    await tx.tradePlanTarget.deleteMany({ where: { planId: plan.id } });
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: {
        tradingAccountId: d.tradingAccountId,
        symbol,
        symbolRaw: d.symbolRaw ?? d.symbol,
        direction: d.direction,
        plannedEntry: new Decimal(d.plannedEntry).toDecimalPlaces(8),
        stopLoss: d.stopLoss ? new Decimal(d.stopLoss).toDecimalPlaces(8) : null,
        targets: {
          create: (d.targets ?? []).map((t) => ({
            level: t.level,
            price: new Decimal(t.price).toDecimalPlaces(8),
            partialPercent:
              t.partialPercent != null ? new Decimal(t.partialPercent).toDecimalPlaces(2) : null,
          })),
        },
        plannedVolume:
          d.plannedVolume != null
            ? new Decimal(d.plannedVolume).toDecimalPlaces(2)
            : calc.calc.plannedVolumeUsed != null
              ? new Decimal(calc.calc.plannedVolumeUsed.toFixed(2)) // engine-sized volume persists (§4)
              : null,
        riskBasis: d.riskBasis,
        riskPercentage:
          d.riskPercentage != null ? new Decimal(d.riskPercentage).toDecimalPlaces(4) : null,
        fixedCashRisk:
          d.fixedCashRisk != null ? new Decimal(d.fixedCashRisk).toDecimalPlaces(2) : null,
        ...calcColumns,
        calcAssumptions: JSON.parse(
          JSON.stringify({
            errors: calc.calc.errors,
            warnings: calc.calc.warnings,
            assumptions: calc.calc.assumptions,
            blendBasis: calc.calc.blendBasis,
          }),
        ),
        strategyId: d.strategyId ?? null,
        setupType: d.setupType ?? null,
        setupLabel: d.setupLabel ?? null,
        timeframe: d.timeframe ?? null,
        session: d.session ?? null,
        plannedEntryTime: d.plannedEntryTime ?? null,
        expiresAt: d.expiresAt ?? null,
        marketBias: d.marketBias ?? null,
        setupRationale: d.setupRationale ?? null,
        entryConfirmation: d.entryConfirmation ?? null,
        liquidityTarget: d.liquidityTarget ?? null,
        invalidationCondition: d.invalidationCondition ?? null,
        notes: d.notes ?? null,
        checklistResults: checklist ? JSON.parse(JSON.stringify(checklist)) : undefined,
        checklistTemplateId: template?.id ?? null,
        newsRiskSnapshot: news.snapshot,
        newsEvaluatedAt: new Date(news.evaluatedAt),
        statusReason: "Draft updated.",
      },
    });
    await recordHistory(tx, plan.id, userId, "DRAFT", "DRAFT", "Draft updated");
  });
  await audit(userId, "TRADE_PLAN_UPDATED", plan.id, { symbol, direction: d.direction });
  return { ok: true, message: "Draft updated.", id: plan.id, status: "DRAFT" };
}

// ─── validation + lifecycle transitions (§5/§6) ──────────────────────────────

/**
 * Server-side risk validation (§5 — the frontend is never the authority).
 * On ALLOW/ALLOW_WITH_WARNING the plan may become READY (approvedSnapshot is
 * frozen so later risk-profile edits never reinterpret the approval); on
 * BLOCK it becomes BLOCKED and STAYS blocked until re-evaluation passes.
 */
export async function validatePlanAction(planId: string): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  if (!["DRAFT", "BLOCKED", "READY"].includes(plan.status)) {
    return { ok: false, message: `A ${plan.status} plan is not (re-)validatable.` };
  }

  const result = await validateTradePlan(userId, planId);
  if (!result.ok || !result.decision) {
    return { ok: false, message: result.message ?? "Risk evaluation failed." };
  }
  const decision = result.decision;
  const allowed = decision.allowed; // ALLOW | ALLOW_WITH_WARNING

  const to: TradePlanStatus = allowed ? "READY" : "BLOCKED";
  assertTransition(plan.status as TradePlanStatus, to);
  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: {
        status: to,
        statusReason: allowed
          ? `Server-side validation passed: ${decision.outcome}.`
          : `Server-side validation blocked the plan: ${decision.violatedRules.map((r) => r.code).join(", ")}.`,
        approvedSnapshot:
          allowed && plan.status !== "READY"
            ? JSON.parse(
                JSON.stringify({
                  approvedAt: new Date().toISOString(),
                  decision: decision,
                  plannedEntry: plan.plannedEntry,
                  stopLoss: plan.stopLoss,
                  plannedVolume: plan.plannedVolume,
                  riskAmount: plan.riskAmount,
                  plannedRR: plan.plannedRR,
                }),
              )
            : undefined,
      },
    });
    await recordHistory(tx, plan.id, userId, plan.status as TradePlanStatus, to, decision.outcome);
  });
  if (!allowed) {
    await createNotificationIfAllowed(
      userId,
      "PLANNER_PLAN_BLOCKED",
      "Trade plan blocked",
      `${plan.symbol} plan was blocked by the risk engine: ${decision.violatedRules[0]?.message ?? "risk rules"}`,
    );
  }
  return {
    ok: true,
    message: allowed
      ? `Validation passed (${decision.outcome}) — plan is READY.`
      : "Plan BLOCKED by the risk engine.",
    id: plan.id,
    status: to,
    riskOutcome: decision.outcome,
  };
}

/** READY → ACTIVE, re-validating first (conditions may have changed). */
export async function activatePlanAction(planId: string): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  assertTransition(plan.status as TradePlanStatus, "ACTIVE"); // READY → ACTIVE only

  const result = await validateTradePlan(userId, planId);
  if (!result.ok || !result.decision) {
    return { ok: false, message: result.message ?? "Risk evaluation failed." };
  }
  if (!result.decision.allowed) {
    await db.$transaction(async (tx) => {
      await tx.tradePlan.update({
        where: { id: plan.id },
        data: { status: "BLOCKED", statusReason: "Re-validation blocked activation." },
      });
      await recordHistory(
        tx,
        plan.id,
        userId,
        plan.status as TradePlanStatus,
        "BLOCKED",
        "Activation re-validation blocked",
      );
    });
    return {
      ok: false,
      message: "Re-validation blocked the plan before activation — it is BLOCKED now.",
      riskOutcome: "BLOCK",
    };
  }
  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: { status: "ACTIVE", statusReason: "Activated by the trader." },
    });
    await recordHistory(
      tx,
      plan.id,
      userId,
      plan.status as TradePlanStatus,
      "ACTIVE",
      "Plan activated",
    );
  });
  await audit(userId, "TRADE_PLAN_ACTIVATED", plan.id, {});
  return { ok: true, message: "Plan ACTIVE — track the execution.", id: plan.id, status: "ACTIVE" };
}

// ─── execution tracking (§12) ────────────────────────────────────────────────

export async function confirmExecutionAction(
  planId: string,
  input: unknown,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const parsed = executionSchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };

  if (d.executionStatus === "NOT_EXECUTED") {
    assertTransition(plan.status as TradePlanStatus, "MISSED");
    await db.$transaction(async (tx) => {
      await tx.tradePlan.update({
        where: { id: plan.id },
        data: {
          status: "MISSED",
          statusReason: d.executionNotes?.slice(0, 500) ?? "Recorded as not executed.",
          executedAt: d.executedAt ?? new Date(),
          executionStatus: "NOT_EXECUTED",
        },
      });
      await recordHistory(
        tx,
        plan.id,
        userId,
        plan.status as TradePlanStatus,
        "MISSED",
        "Not executed",
      );
    });
    return { ok: true, message: "Plan recorded as MISSED.", id: plan.id, status: "MISSED" };
  }

  assertTransition(plan.status as TradePlanStatus, "EXECUTED");
  if (!d.actualEntry || !d.actualVolume) {
    return {
      ok: false,
      message: "Actual entry price and volume are required to record an execution.",
      fieldErrors: {
        actualEntry: d.actualEntry ? "" : "required",
        actualVolume: d.actualVolume ? "" : "required",
      },
    };
  }

  // Signed slippage in pips via the Phase 3 pip engine (positive = worse fill).
  const spec = await resolveSpecForSymbol(plan.symbol);
  const slippagePips = spec
    ? slippagePipsFor(
        plan.direction as "BUY" | "SELL",
        plan.plannedEntry.toString(),
        d.actualEntry,
        spec.pipSize,
      )
    : null;

  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: {
        status: "EXECUTED",
        statusReason:
          d.executionStatus === "AS_PLANNED"
            ? "Executed as planned."
            : "Executed with modifications.",
        executedAt: d.executedAt ?? new Date(),
        executionStatus: d.executionStatus,
        actualEntry: new Decimal(d.actualEntry as string | number).toDecimalPlaces(8),
        actualVolume: new Decimal(d.actualVolume as string | number).toDecimalPlaces(2),
        actualStopLoss: d.actualStopLoss ? new Decimal(d.actualStopLoss).toDecimalPlaces(8) : null,
        actualTakeProfit: d.actualTakeProfit
          ? new Decimal(d.actualTakeProfit).toDecimalPlaces(8)
          : null,
        executionSpread:
          d.executionSpread != null ? new Decimal(d.executionSpread).toDecimalPlaces(4) : null,
        slippagePips: slippagePips != null ? new Decimal(slippagePips.toFixed(4)) : null,
        executionNotes: d.executionNotes ?? null,
      },
    });
    await recordHistory(
      tx,
      plan.id,
      userId,
      plan.status as TradePlanStatus,
      "EXECUTED",
      `Execution confirmed (${d.executionStatus})${slippagePips != null ? `, slippage ${slippagePips.toFixed(1)} pips` : ""}`,
    );
  });
  await audit(userId, "TRADE_PLAN_EXECUTED", plan.id, {
    executionStatus: d.executionStatus,
    actualEntry: d.actualEntry,
    actualVolume: d.actualVolume,
  });
  return {
    ok: true,
    message: "Execution recorded — the plan can now be converted to a journal trade.",
    id: plan.id,
    status: "EXECUTED",
  };
}

/** ACTIVE → MISSED (planned trade did not happen). */
export async function markMissedPlanAction(
  planId: string,
  reason?: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  assertTransition(plan.status as TradePlanStatus, "MISSED");
  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: {
        status: "MISSED",
        statusReason: reason?.slice(0, 500) ?? "Marked missed by the trader.",
      },
    });
    await recordHistory(
      tx,
      plan.id,
      userId,
      plan.status as TradePlanStatus,
      "MISSED",
      reason ?? "Marked missed",
    );
  });
  return { ok: true, message: "Plan marked MISSED.", id: plan.id, status: "MISSED" };
}

/** Any non-terminal plan → CANCELLED. */
export async function cancelPlanAction(
  planId: string,
  reason?: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  assertTransition(plan.status as TradePlanStatus, "CANCELLED");
  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: {
        status: "CANCELLED",
        statusReason: reason?.slice(0, 500) ?? "Cancelled by the trader.",
      },
    });
    await recordHistory(
      tx,
      plan.id,
      userId,
      plan.status as TradePlanStatus,
      "CANCELLED",
      reason ?? "Cancelled",
    );
  });
  await audit(userId, "TRADE_PLAN_CANCELLED", plan.id, {});
  return { ok: true, message: "Plan cancelled.", id: plan.id, status: "CANCELLED" };
}

/** BLOCKED/READY → DRAFT for another edit cycle. */
export async function movePlanToDraftAction(
  planId: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  assertTransition(plan.status as TradePlanStatus, "DRAFT");
  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: { status: "DRAFT", statusReason: "Returned to draft for edits." },
    });
    await recordHistory(
      tx,
      plan.id,
      userId,
      plan.status as TradePlanStatus,
      "DRAFT",
      "Returned to draft",
    );
  });
  return { ok: true, message: "Plan returned to DRAFT.", id: plan.id, status: "DRAFT" };
}

/** EXECUTED → REVIEWED (post-trade review marker). */
export async function reviewPlanAction(
  planId: string,
  reviewNotes?: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  assertTransition(plan.status as TradePlanStatus, "REVIEWED");
  await db.$transaction(async (tx) => {
    await tx.tradePlan.update({
      where: { id: plan.id },
      data: {
        status: "REVIEWED",
        statusReason: "Reviewed.",
        notes: reviewNotes
          ? [plan.notes, `Review: ${reviewNotes}`].filter(Boolean).join("\n\n")
          : plan.notes,
      },
    });
    await recordHistory(
      tx,
      plan.id,
      userId,
      plan.status as TradePlanStatus,
      "REVIEWED",
      "Plan reviewed",
    );
  });
  return { ok: true, message: "Plan marked REVIEWED.", id: plan.id, status: "REVIEWED" };
}

// ─── MT5 match workflow (§12 — reviewable + reversible) ──────────────────────

export async function linkMt5PositionAction(
  planId: string,
  mt5PositionId: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  const position = await db.mt5Position.findFirst({
    where: { id: mt5PositionId, userId },
    select: { id: true, ticket: true },
  });
  if (!position) return { ok: false, message: "MT5 position not found (or not yours)." };
  await db.tradePlan.update({
    where: { id: plan.id },
    data: { matchedMt5PositionId: position.id },
  });
  await audit(userId, "TRADE_PLAN_MT5_LINKED", plan.id, {
    positionId: position.id,
    ticket: position.ticket,
  });
  return {
    ok: true,
    message: `MT5 position ${position.ticket} linked — you can unlink at any time.`,
    id: plan.id,
  };
}

export async function unlinkMt5PositionAction(
  planId: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  await db.tradePlan.update({ where: { id: plan.id }, data: { matchedMt5PositionId: null } });
  await audit(userId, "TRADE_PLAN_MT5_UNLINKED", plan.id, {});
  return { ok: true, message: "MT5 position link removed.", id: plan.id };
}

// ─── plan → journal conversion (§13, idempotent) ─────────────────────────────

export async function convertPlanToJournalAction(
  planId: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const limit = await rateLimit(`planner-convert:${userId}`, 20, 600);
  if (!limit.success) return { ok: false, message: "Too many conversions — try again later." };

  const plan = await ownedPlan(userId, planId);
  if (!plan) return { ok: false, message: "Trade plan not found." };
  // Idempotency: an already-converted plan returns the existing link.
  if (plan.journalTradeId) {
    return {
      ok: true,
      message: "Plan was already converted to a journal trade.",
      id: plan.id,
      journalTradeId: plan.journalTradeId,
    };
  }
  if (!["EXECUTED", "REVIEWED"].includes(plan.status)) {
    return {
      ok: false,
      message: `Only EXECUTED (or REVIEWED) plans convert to journal trades — this plan is ${plan.status}.`,
    };
  }

  const spec = await resolveSpecForSymbol(plan.symbol);
  const targets = await db.tradePlanTarget.findMany({
    where: { planId: plan.id },
    orderBy: { level: "asc" },
  });
  const tp1 = targets[0]?.price ?? null;

  const direction: "LONG" | "SHORT" = plan.direction === "SELL" ? "SHORT" : "LONG";
  const volume = plan.actualVolume ?? plan.plannedVolume;
  const entry = plan.actualEntry ?? plan.plannedEntry;
  if (volume == null)
    return { ok: false, message: "No volume recorded on the plan — record the execution first." };

  const plannedNotes = [
    plan.marketBias ? `Market bias: ${plan.marketBias}` : null,
    plan.setupRationale ? `Setup rationale: ${plan.setupRationale}` : null,
    plan.entryConfirmation ? `Entry confirmation: ${plan.entryConfirmation}` : null,
    plan.liquidityTarget ? `Liquidity target: ${plan.liquidityTarget}` : null,
    plan.invalidationCondition ? `Invalidation: ${plan.invalidationCondition}` : null,
    plan.setupLabel ? `Setup label: ${plan.setupLabel}` : null,
    plan.notes,
    plan.checklistResults != null
      ? `Pre-trade checklist: ${formatChecklistForNotes(plan.checklistResults as unknown as ChecklistResultSnapshot[])}`
      : null,
    plan.executionNotes ? `Execution notes: ${plan.executionNotes}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const tradeId = await db.$transaction(
    async (tx) => {
      // Re-check inside the transaction (concurrency-safe idempotency).
      const fresh = await tx.tradePlan.findUnique({
        where: { id: plan.id },
        select: { journalTradeId: true, status: true },
      });
      if (!fresh) throw new Error("Plan vanished during conversion.");
      if (fresh.journalTradeId) return fresh.journalTradeId;

      const trade = await tx.trade.create({
        data: {
          userId,
          tradingAccountId: plan.tradingAccountId,
          strategyId: plan.strategyId,
          market: "FOREX",
          asset: plan.symbol,
          direction: direction === "LONG" ? "CALL" : "PUT", // mirrored placeholder on the binary spine
          stake: plan.riskAmount ?? new Decimal(0), // risk-amount snapshot (journal convention)
          payoutPercent: new Decimal(0), // neutral: no binary payout semantics
          expiryMinutes: 0,
          openedAt: plan.executedAt ?? new Date(),
          result: "OPEN",
          profitLoss: new Decimal(0),
          timeframe: plan.timeframe,
          setupNotes: plannedNotes || null,
          followedPlan: plan.executionStatus !== "MODIFIED",
          tags: ["planner"],
          forexDetail: {
            create: {
              direction,
              volumeLots: new Decimal(volume).toDecimalPlaces(2),
              entryPrice: new Decimal(entry).toDecimalPlaces(8),
              stopLoss:
                (plan.actualStopLoss ?? plan.stopLoss) != null
                  ? new Decimal((plan.actualStopLoss ?? plan.stopLoss)!).toDecimalPlaces(8)
                  : null,
              takeProfit:
                (plan.actualTakeProfit ?? tp1) != null
                  ? new Decimal((plan.actualTakeProfit ?? tp1)!).toDecimalPlaces(8)
                  : null,
              plannedRiskAmount:
                plan.riskAmount != null ? new Decimal(plan.riskAmount).toDecimalPlaces(2) : null,
              plannedRiskPct:
                plan.riskPercent != null ? new Decimal(plan.riskPercent).toDecimalPlaces(4) : null,
              plannedRR:
                plan.plannedRR != null ? new Decimal(plan.plannedRR).toDecimalPlaces(4) : null,
              session: plan.session,
              spreadPips: plan.executionSpread != null ? Number(plan.executionSpread) : null,
              slippagePips: plan.slippagePips != null ? Number(plan.slippagePips) : null,
              setupType: plan.setupType,
              status: "OPEN",
            },
          },
        },
      });

      await tx.tradePlan.update({
        where: { id: plan.id },
        data: { journalTradeId: trade.id, convertedAt: new Date() },
      });
      await recordHistory(
        tx,
        plan.id,
        userId,
        plan.status as TradePlanStatus,
        plan.status as TradePlanStatus,
        `Converted to journal trade ${trade.id}`,
      );
      return trade.id;
    },
    { timeout: 120_000 },
  ); // multi-table write — the 5s default is too tight (see PROJECT_RULES)

  await audit(userId, "TRADE_PLAN_CONVERTED", plan.id, {
    journalTradeId: tradeId,
    specResolved: spec != null,
  });
  return {
    ok: true,
    message:
      "Journal trade created from the plan (planned AND actual values preserved; the plan record is untouched).",
    id: plan.id,
    journalTradeId: tradeId,
  };
}

// ─── checklist templates (§7) ────────────────────────────────────────────────

const checklistItemSchema = z.object({
  category: z.enum([
    "MARKET_CONDITIONS",
    "SETUP_CONFIRMATION",
    "RISK_MANAGEMENT",
    "DISCIPLINE",
    "CUSTOM",
  ]),
  label: z.string().min(1).max(200),
  enabled: z.boolean().default(true),
});

export async function saveChecklistTemplateAction(input: {
  id?: string | null;
  name: string;
  strategyId?: string | null;
  items: { category: string; label: string; enabled?: boolean }[];
}): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const name = String(input.name ?? "").trim();
  if (name.length < 1 || name.length > 120) {
    return {
      ok: false,
      message: "Template name must be 1–120 characters.",
      fieldErrors: { name: "invalid" },
    };
  }
  if (input.strategyId) {
    const strategy = await db.forexStrategy.findFirst({
      where: { id: input.strategyId, userId },
      select: { id: true },
    });
    if (!strategy)
      return {
        ok: false,
        message: "Strategy not found.",
        fieldErrors: { strategyId: "Unknown strategy." },
      };
  }
  const items = (input.items ?? []).map((item, i) => ({
    category: (
      [
        "MARKET_CONDITIONS",
        "SETUP_CONFIRMATION",
        "RISK_MANAGEMENT",
        "DISCIPLINE",
        "CUSTOM",
      ] as const
    ).includes(item.category as never)
      ? (item.category as
          "MARKET_CONDITIONS" | "SETUP_CONFIRMATION" | "RISK_MANAGEMENT" | "DISCIPLINE" | "CUSTOM")
      : "CUSTOM",
    label: String(item.label ?? "").trim(),
    enabled: item.enabled ?? true,
    sortOrder: i,
  }));
  const labels = items.map((i) => i.label.toLowerCase());
  if (items.length === 0) return { ok: false, message: "A template needs at least one item." };
  if (items.length > 100) return { ok: false, message: "A template is limited to 100 items." };
  if (labels.some((l) => l.length === 0))
    return { ok: false, message: "Checklist item labels cannot be empty." };
  if (new Set(labels).size !== labels.length)
    return { ok: false, message: "Duplicate checklist items are not allowed." };

  if (input.id) {
    const template = await ownedTemplate(userId, input.id);
    if (!template) return { ok: false, message: "Template not found." };
    await db.$transaction(async (tx) => {
      await tx.checklistItem.deleteMany({ where: { templateId: template.id } });
      await tx.checklistTemplate.update({
        where: { id: template.id },
        data: {
          name,
          strategyId: input.strategyId ?? null,
          items: { create: items },
        },
      });
    });
    return { ok: true, message: "Checklist template updated.", id: template.id };
  }
  const created = await db.checklistTemplate.create({
    data: { userId, name, strategyId: input.strategyId ?? null, items: { create: items } },
  });
  return { ok: true, message: "Checklist template created.", id: created.id };
}

export async function toggleChecklistItemAction(
  itemId: string,
  enabled: boolean,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const item = await db.checklistItem.findFirst({
    where: { id: itemId, template: { userId } },
    select: { id: true },
  });
  if (!item) return { ok: false, message: "Checklist item not found." };
  await db.checklistItem.update({ where: { id: item.id }, data: { enabled } });
  return { ok: true, message: enabled ? "Item enabled." : "Item disabled." };
}

export async function deleteChecklistItemAction(
  itemId: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const item = await db.checklistItem.findFirst({
    where: { id: itemId, template: { userId } },
    select: { id: true },
  });
  if (!item) return { ok: false, message: "Checklist item not found." };
  await db.checklistItem.delete({ where: { id: item.id } });
  return { ok: true, message: "Item deleted." };
}

export async function addChecklistItemAction(
  templateId: string,
  category: string,
  label: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const template = await ownedTemplate(userId, templateId);
  if (!template) return { ok: false, message: "Template not found." };
  const trimmed = label.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    return { ok: false, message: "Label must be 1–200 characters." };
  }
  const existing = await db.checklistItem.findMany({
    where: { templateId },
    select: { label: true, sortOrder: true },
  });
  if (existing.some((i) => i.label.toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, message: "This item already exists in the template." };
  }
  await db.checklistItem.create({
    data: {
      templateId,
      category: ([
        "MARKET_CONDITIONS",
        "SETUP_CONFIRMATION",
        "RISK_MANAGEMENT",
        "DISCIPLINE",
        "CUSTOM",
      ].includes(category)
        ? category
        : "CUSTOM") as "CUSTOM",
      label: trimmed,
      enabled: true,
      sortOrder: existing.length,
    },
  });
  return { ok: true, message: "Item added." };
}

export async function deleteChecklistTemplateAction(
  templateId: string,
): Promise<PlanActionOk | PlanActionFail> {
  const { userId } = await requireUser();
  const template = await ownedTemplate(userId, templateId);
  if (!template) return { ok: false, message: "Template not found." };
  if (template.isDefault)
    return {
      ok: false,
      message: "The default template cannot be deleted — edit its items instead.",
    };
  const planCount = await db.tradePlan.count({
    where: { userId, checklistTemplateId: templateId },
  });
  if (planCount > 0) {
    return {
      ok: false,
      message:
        "Plans reference this template — it cannot be deleted (historical snapshots unaffected).",
    };
  }
  await db.checklistTemplate.delete({ where: { id: template.id } });
  return { ok: true, message: "Template deleted." };
}

// ─── live preview (§4 — recalculation WITHOUT React-side formulas) ───────────

export interface PlanPreviewOk {
  ok: true;
  calc: PlannerCalcPreview;
}
export interface PlanPreviewFail {
  ok: false;
  message: string;
}

/**
 * Recalculate the workspace bundle on every input change (debounced by the
 * client). All math stays in the VERIFIED Phase 3 engines behind the planner
 * bundle — no pip/lot/margin formula is duplicated in any component.
 */
export async function calculatePlanPreviewAction(
  input: unknown,
): Promise<PlanPreviewOk | PlanPreviewFail> {
  const { userId } = await requireUser();
  const parsed = planInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid calculator input." };
  const d = parsed.data;
  const calc = await computePlanCalcSnapshot(userId, d.tradingAccountId, {
    symbol: normalizeSymbol(d.symbol),
    direction: d.direction,
    plannedEntry: d.plannedEntry,
    stopLoss: d.stopLoss ?? null,
    targets: d.targets ?? [],
    plannedVolume: d.plannedVolume ?? null,
    riskBasis: d.riskBasis,
    riskPercentage: d.riskPercentage ?? null,
    fixedCashRisk: d.fixedCashRisk ?? null,
  });
  if (!calc.ok) return { ok: false, message: calc.message };
  return { ok: true, calc: serializePlannerCalc(calc.calc) };
}

// ─── plan detail (§5/§12 panels) ─────────────────────────────────────────────

export interface PlanDetailView {
  id: string;
  tradingAccountId: string;
  symbol: string;
  direction: string;
  status: string;
  statusReason: string | null;
  plannedEntry: string;
  stopLoss: string | null;
  targets: { level: number; price: string; partialPercent: string | null }[];
  plannedVolume: string | null;
  riskBasis: string;
  riskPercentage: string | null;
  fixedCashRisk: string | null;
  setupType: string | null;
  riskAmount: string | null;
  riskPercent: string | null;
  plannedRR: string | null;
  marginEstimate: string | null;
  notionalExposure: string | null;
  checklistResults: ChecklistResultSnapshot[] | null;
  riskDecision: Record<string, unknown> | null;
  riskEvaluatedAt: string | null;
  approvedSnapshotAt: string | null;
  expiresAt: string | null;
  plannedEntryTime: string | null;
  notes: {
    marketBias: string | null;
    setupRationale: string | null;
    entryConfirmation: string | null;
    liquidityTarget: string | null;
    invalidationCondition: string | null;
    notes: string | null;
  };
  setupLabel: string | null;
  timeframe: string | null;
  session: string | null;
  strategyId: string | null;
  execution: {
    executedAt: string | null;
    executionStatus: string | null;
    actualEntry: string | null;
    actualVolume: string | null;
    actualStopLoss: string | null;
    actualTakeProfit: string | null;
    executionSpread: string | null;
    slippagePips: string | null;
    matchedMt5PositionId: string | null;
  };
  newsRiskSnapshot: Record<string, unknown> | null;
  newsEvaluatedAt: string | null;
  journalTradeId: string | null;
  history: { fromStatus: string | null; toStatus: string; reason: string | null; at: string }[];
  matchCandidates: {
    positionId: string;
    ticket: string;
    symbol: string;
    direction: string;
    volumeLots: number;
    entryPrice: number;
    openTime: string;
    score: number;
    strength: string;
    matched: string[];
    mismatches: string[];
  }[];
}

/** Ownership-scoped full plan view for the management panel. */
export async function getPlanDetailAction(
  planId: string,
): Promise<{ ok: true; plan: PlanDetailView | null } | PlanActionFail> {
  const { userId } = await requireUser();
  const plan = await db.tradePlan.findFirst({
    where: { id: planId, userId },
    include: {
      targets: { orderBy: { level: "asc" } },
      statusHistory: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!plan) return { ok: true, plan: null };
  const candidatesResult = await listPlanMatchCandidates(userId, planId);
  const decision = plan.riskDecision as Record<string, unknown> | null;
  const approved = (plan.approvedSnapshot as { approvedAt?: string } | null) ?? null;
  return {
    ok: true,
    plan: {
      id: plan.id,
      tradingAccountId: plan.tradingAccountId,
      symbol: plan.symbol,
      direction: plan.direction,
      status: plan.status,
      statusReason: plan.statusReason,
      plannedEntry: plan.plannedEntry.toString(),
      stopLoss: plan.stopLoss?.toString() ?? null,
      targets: plan.targets.map((t) => ({
        level: t.level,
        price: t.price.toString(),
        partialPercent: t.partialPercent?.toString() ?? null,
      })),
      plannedVolume: plan.plannedVolume?.toString() ?? null,
      riskBasis: plan.riskBasis,
      riskPercentage: plan.riskPercentage?.toString() ?? null,
      fixedCashRisk: plan.fixedCashRisk?.toString() ?? null,
      setupType: plan.setupType,
      riskAmount: plan.riskAmount?.toString() ?? null,
      riskPercent: plan.riskPercent?.toString() ?? null,
      plannedRR: plan.plannedRR?.toString() ?? null,
      marginEstimate: plan.marginEstimate?.toString() ?? null,
      notionalExposure: plan.notionalExposure?.toString() ?? null,
      checklistResults:
        (plan.checklistResults as unknown as ChecklistResultSnapshot[] | null) ?? null,
      riskDecision: decision,
      riskEvaluatedAt: plan.riskEvaluatedAt?.toISOString() ?? null,
      approvedSnapshotAt: approved?.approvedAt ?? null,
      expiresAt: plan.expiresAt?.toISOString() ?? null,
      plannedEntryTime: plan.plannedEntryTime?.toISOString() ?? null,
      notes: {
        marketBias: plan.marketBias,
        setupRationale: plan.setupRationale,
        entryConfirmation: plan.entryConfirmation,
        liquidityTarget: plan.liquidityTarget,
        invalidationCondition: plan.invalidationCondition,
        notes: plan.notes,
      },
      setupLabel: plan.setupLabel,
      timeframe: plan.timeframe,
      session: plan.session,
      strategyId: plan.strategyId,
      execution: {
        executedAt: plan.executedAt?.toISOString() ?? null,
        executionStatus: plan.executionStatus,
        actualEntry: plan.actualEntry?.toString() ?? null,
        actualVolume: plan.actualVolume?.toString() ?? null,
        actualStopLoss: plan.actualStopLoss?.toString() ?? null,
        actualTakeProfit: plan.actualTakeProfit?.toString() ?? null,
        executionSpread: plan.executionSpread?.toString() ?? null,
        slippagePips: plan.slippagePips?.toString() ?? null,
        matchedMt5PositionId: plan.matchedMt5PositionId,
      },
      newsRiskSnapshot: (plan.newsRiskSnapshot as Record<string, unknown> | null) ?? null,
      newsEvaluatedAt: plan.newsEvaluatedAt?.toISOString() ?? null,
      journalTradeId: plan.journalTradeId,
      history: plan.statusHistory.map((h) => ({
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        reason: h.reason,
        at: h.createdAt.toISOString(),
      })),
      matchCandidates: candidatesResult.ok ? (candidatesResult.candidates ?? []) : [],
    },
  };
}

// ─── checklist helpers ───────────────────────────────────────────────────────

type TemplateRow = ChecklistTemplate & { items: ChecklistItem[] };

async function ownedTemplate(
  userId: string,
  templateId: string | null,
): Promise<TemplateRow | null> {
  if (!templateId) return ensureDefaultChecklistTemplate(userId);
  const template = await db.checklistTemplate.findFirst({
    where: { id: templateId, userId },
    include: { items: { orderBy: { sortOrder: "asc" } } },
  });
  return template;
}

/** §11: the plan stores WHICH items were presented and how the trader answered. */
function buildSnapshot(template: TemplateRow, checkedItemIds: string[]): ChecklistResultSnapshot[] {
  const checked = new Set(checkedItemIds);
  return template.items
    .filter((i) => i.enabled)
    .map((i) => ({
      itemId: i.id,
      category: i.category,
      label: i.label,
      checked: checked.has(i.id),
    }));
}

function formatChecklistForNotes(results: ChecklistResultSnapshot[]): string {
  const c = checklistCompletion(results);
  const missed = results.filter((r) => !r.checked).map((r) => r.label);
  return `${c.checked}/${c.total} checked (${c.percent}%)${missed.length ? `; unchecked: ${missed.join(", ")}` : ""}`;
}

// ─── slippage helper ─────────────────────────────────────────────────────────

/**
 * Signed slippage in pips (positive = worse than planned) using the spec's
 * pip size — the same pip definition the Phase 3 engine uses.
 */
function slippagePipsFor(
  direction: "BUY" | "SELL",
  plannedEntry: string,
  actualEntry: string | number,
  pipSize: number,
): number {
  const planned = new Decimal(plannedEntry);
  const actual = new Decimal(actualEntry);
  const diff = direction === "BUY" ? actual.minus(planned) : planned.minus(actual);
  return Number(diff.div(pipSize).toFixed(4));
}
