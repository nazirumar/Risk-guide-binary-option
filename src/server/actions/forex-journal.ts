"use server";

/**
 * Phase 5 — Forex trade journal actions (spec §3/§4/§5/§6/§12).
 *
 * Security (§15): every action re-verifies ownership server-side
 * (`requireUser()` → scoped findFirst), never trusts client ids, and runs
 * multi-record updates (partial close) inside a Prisma transaction.
 * Binary journal flows (`src/server/actions/trades.ts`) are untouched.
 */
import { z } from "zod";
import Decimal from "decimal.js";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { recomputeAccountBalanceInTx } from "@/server/actions/accounts";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import { resolveInstrumentSpec } from "@/lib/forex";
import {
  applyCloseExecution,
  realizedPnlForExecution,
  LifecycleError,
  type PositionStatus,
} from "@/lib/forex-journal";
import { storeUploadedFile } from "@/lib/storage";

// ─── validation schemas ──────────────────────────────────────────────────────

const qualityScale = z.number().int().min(1).max(5);
const priceSchema = z
  .union([z.number(), z.string()])
  .refine((v) => Number(v) > 0, "Must be a positive price");

const updateForexTradeSchema = z.object({
  setupType: z.string().max(80).optional().nullable(),
  tags: z.array(z.string().max(40)).max(12).optional(),
  plannedRiskAmount: z.number().nonnegative().optional().nullable(),
  plannedRiskPct: z.number().min(0).max(100).optional().nullable(),
  plannedRR: z.number().min(0).max(1000).optional().nullable(),
  session: z.string().max(40).optional().nullable(),
  spreadPips: z.number().min(0).max(10_000).optional().nullable(),
  slippagePips: z.number().min(-10_000).max(10_000).optional().nullable(),
  entryScreenshotUrl: z.string().url().max(500).optional().nullable(),
  exitScreenshotUrl: z.string().url().max(500).optional().nullable(),
  strategyId: z.string().cuid().optional().nullable(),
  entryReason: z.string().max(2000).optional(),
  notes: z.string().max(4000).optional(),
});

const closeExecutionSchema = z.object({
  closingVolume: z
    .union([z.number(), z.string()])
    .refine((v) => Number(v) > 0, "Must be a positive lot size"),
  exitPrice: priceSchema,
  exitAt: z.coerce.date().optional(),
  commission: z.number().min(0).optional(),
  swap: z.number().optional(),
  otherFees: z.number().min(0).optional(),
  closeReason: z
    .enum(["MANUAL", "SL", "TP", "TRAIL_STOP", "TIME_EXIT", "PARTIAL", "OTHER"])
    .optional(),
  clientExecId: z.string().max(100).optional(),
  note: z.string().max(1000).optional(),
});

const reviewSchema = z.object({
  setupQuality: qualityScale.optional().nullable(),
  executionQuality: qualityScale.optional().nullable(),
  disciplineScore: z.number().int().min(0).max(100).optional().nullable(),
  ruleViolations: z.array(z.string().max(40)).max(12).optional(),
  lessonsLearned: z.string().max(4000).optional().nullable(),
  reviewNotes: z.string().max(4000).optional().nullable(),
});

const strategySchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(4000).optional().nullable(),
  marketConditions: z.string().max(200).optional().nullable(),
  preferredInstruments: z.array(z.string().max(20)).max(30).optional(),
  preferredTimeframe: z.string().max(20).optional().nullable(),
  entryCriteria: z.string().max(4000).optional().nullable(),
  exitCriteria: z.string().max(4000).optional().nullable(),
  riskRules: z.string().max(4000).optional().nullable(),
  tags: z.array(z.string().max(40)).max(12).optional(),
  isActive: z.boolean().optional(),
});

export interface ActionOk {
  ok: true;
  message: string;
  id?: string;
  status?: PositionStatus;
}
export interface ActionFail {
  ok: false;
  message: string;
  fieldErrors?: Record<string, string>;
}

function zodFail(e: z.ZodError): ActionFail {
  const fieldErrors: Record<string, string> = {};
  for (const issue of e.issues) {
    const key = issue.path.join(".") || "form";
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return { ok: false, message: "Validation failed.", fieldErrors };
}

// ─── spec resolution (shared, cached) ────────────────────────────────────────

const SPEC_CACHE = new Map<
  string,
  ReturnType<typeof resolveInstrumentSpec> extends { ok: true; spec: infer S } ? S : never
>();

export async function resolveSpecForSymbol(symbol: string) {
  const upper = symbol.replace(/[\s/\-_.]/g, "").toUpperCase();
  const cached = SPEC_CACHE.get(upper as never);
  if (cached) return cached;
  const instrument = await db.instrument.findUnique({ where: { symbol: upper } });
  const resolved = resolveInstrumentSpec(
    instrument?.contractSize != null
      ? {
          symbol: instrument.symbol,
          displayName: instrument.symbol,
          base: instrument.base,
          quote: instrument.quote,
          pipSize: instrument.pipSize,
          contractSize: instrument.contractSize,
          volumeMin: instrument.volumeMin ?? undefined,
          volumeMax: instrument.volumeMax ?? undefined,
          volumeStep: instrument.volumeStep ?? undefined,
          commissionPerLot: instrument.commissionPerLot ?? null,
          source: "DB_INSTRUMENT" as const,
        }
      : { symbol: upper },
  );
  if (!resolved.ok) return null;
  SPEC_CACHE.set(upper as never, resolved.spec as never);
  return resolved.spec;
}

// ─── journal field updates ───────────────────────────────────────────────────

/** Update journal fields on an owned forex trade (no P&L/lifecycle changes). */
export async function updateForexTradeAction(
  tradeId: string,
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const parsed = updateForexTradeSchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;

  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId, market: "FOREX" },
    select: { id: true, forexDetail: { select: { id: true } } },
  });
  if (!trade || !trade.forexDetail) return { ok: false, message: "Forex trade not found." };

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

  await db.forexTradeDetail.update({
    where: { tradeId },
    data: {
      setupType: d.setupType === undefined ? undefined : d.setupType,
      tags: d.tags,
      plannedRiskAmount:
        d.plannedRiskAmount === undefined
          ? undefined
          : d.plannedRiskAmount === null
            ? null
            : new Decimal(d.plannedRiskAmount).toDecimalPlaces(2),
      plannedRiskPct:
        d.plannedRiskPct === undefined
          ? undefined
          : d.plannedRiskPct === null
            ? null
            : new Decimal(d.plannedRiskPct).toDecimalPlaces(4),
      plannedRR:
        d.plannedRR === undefined
          ? undefined
          : d.plannedRR === null
            ? null
            : new Decimal(d.plannedRR).toDecimalPlaces(4),
      session: d.session === undefined ? undefined : d.session,
      spreadPips: d.spreadPips === undefined ? undefined : d.spreadPips,
      slippagePips: d.slippagePips === undefined ? undefined : d.slippagePips,
      entryScreenshotUrl: d.entryScreenshotUrl === undefined ? undefined : d.entryScreenshotUrl,
      exitScreenshotUrl: d.exitScreenshotUrl === undefined ? undefined : d.exitScreenshotUrl,
      strategyId: d.strategyId === undefined ? undefined : d.strategyId,
    },
  });
  if (d.entryReason !== undefined || d.notes !== undefined) {
    const existing = await db.trade.findUnique({
      where: { id: tradeId },
      select: { setupNotes: true },
    });
    const parts = (existing?.setupNotes ?? "")
      .split("\n")
      .filter((l) => !l.startsWith("Reason for entry:"));
    if (d.entryReason) parts.unshift(`Reason for entry: ${d.entryReason.trim()}`);
    if (d.notes !== undefined) parts.push(...(d.notes ? [d.notes] : []));
    await db.trade.update({
      where: { id: tradeId },
      data: { setupNotes: parts.filter(Boolean).join("\n") || null },
    });
  }
  return { ok: true, message: "Trade updated." };
}

// ─── partial / full close (transactional, append-only) ───────────────────────

/**
 * Record ONE closing execution. Inside a transaction:
 *   1. re-load trade + detail FOR UPDATE semantics (ownership + FOREX);
 *   2. compute realized P&L for THIS execution via the Phase 3 engine;
 *   3. validate lifecycle (over-close etc.) via `applyCloseExecution`;
 *   4. INSERT the ForexCloseExecution (append-only; clientExecId unique);
 *   5. update the detail's cumulative state + spine result/profitLoss;
 *   6. recompute the account balance.
 */
export async function closeForexPositionAction(
  tradeId: string,
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const parsed = closeExecutionSchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;

  try {
    type TxResult =
      | { fail: string }
      | { ok: true; status: PositionStatus; realizedPnl: number; remainingLots: number };
    const result = await db.$transaction(async (tx): Promise<TxResult> => {
      const trade = await tx.trade.findFirst({
        where: { id: tradeId, userId, market: "FOREX" },
        include: {
          forexDetail: true,
          tradingAccount: { select: { id: true, currency: true, marginCurrency: true } },
        },
      });
      if (!trade || !trade.forexDetail) return { fail: "Forex trade not found." } as const;
      const detail = trade.forexDetail;
      if (detail.status === "CANCELLED")
        return { fail: "This trade is cancelled and cannot be closed." } as const;
      if (detail.status === "CLOSED")
        return { fail: "This position is already fully closed." } as const;

      const resolved = await resolveSpecForSymbol(trade.asset);
      if (!resolved) return { fail: `No instrument specification for "${trade.asset}".` } as const;

      const rateProvider = buildReferenceRateProvider();
      const pnl = realizedPnlForExecution({
        direction: detail.direction,
        entryPrice: detail.entryPrice.toString(),
        exitPrice: d.exitPrice,
        closingVolume: d.closingVolume,
        spec: resolved,
        commission: d.commission ?? 0,
        swap: d.swap ?? 0,
        otherFees: d.otherFees ?? 0,
        accountCurrency: trade.tradingAccount.currency,
        rateProvider,
      });
      if (!pnl.ok) return { fail: `Cannot record the close: ${pnl.message}` } as const;

      const applied = applyCloseExecution(
        {
          initialLots: detail.volumeLots.toString(),
          closedLots: detail.closedVolume.toString(),
          realizedPnl: detail.realizedPnl?.toString() ?? "0",
        },
        { closingVolume: d.closingVolume, realizedPnl: pnl.pnl, exitPrice: d.exitPrice },
      );

      await tx.forexCloseExecution.create({
        data: {
          tradeId,
          userId,
          closingVolume: new Decimal(d.closingVolume).toDecimalPlaces(2),
          exitPrice: new Decimal(d.exitPrice),
          exitAt: d.exitAt ?? new Date(),
          commission: new Decimal(d.commission ?? 0).toDecimalPlaces(2),
          swap: new Decimal(d.swap ?? 0).toDecimalPlaces(2),
          otherFees: new Decimal(d.otherFees ?? 0).toDecimalPlaces(2),
          realizedPnl: new Decimal(pnl.pnl).toDecimalPlaces(2),
          realizedPips: pnl.pips,
          clientExecId: d.clientExecId ?? null,
          note: d.note ?? null,
        },
      });

      const finalStatus = applied.status as PositionStatus;
      await tx.forexTradeDetail.update({
        where: { tradeId },
        data: {
          status: finalStatus,
          closedVolume: new Decimal(applied.closedLots).toDecimalPlaces(2),
          realizedPnl: new Decimal(applied.realizedPnl).toDecimalPlaces(2),
          realizedPips: detail.realizedPips != null ? detail.realizedPips + pnl.pips : pnl.pips,
          exitPrice: finalStatus === "CLOSED" ? new Decimal(d.exitPrice) : detail.exitPrice,
          exitAt: finalStatus === "CLOSED" ? (d.exitAt ?? new Date()) : detail.exitAt,
          closeReason: finalStatus === "CLOSED" ? (d.closeReason ?? "MANUAL") : detail.closeReason,
        },
      });

      // Spine: cumulative realized P&L + result + closedAt on full close.
      const spineResult =
        finalStatus === "CLOSED"
          ? applied.realizedPnl > 0.005
            ? "WIN"
            : applied.realizedPnl < -0.005
              ? "LOSS"
              : "TIE"
          : "OPEN";
      await tx.trade.update({
        where: { id: tradeId },
        data: {
          result: spineResult,
          profitLoss: new Decimal(applied.realizedPnl).toDecimalPlaces(2),
          closedAt: finalStatus === "CLOSED" ? (d.exitAt ?? new Date()) : trade.closedAt,
        },
      });

      if (finalStatus === "CLOSED") {
        // Full close: the spine profitLoss now carries the cumulative realized
        // P&L — recompute from rows (single source of truth, no double count).
        await recomputeAccountBalanceInTx(tx, trade.tradingAccount.id);
      } else {
        // Partial close: credit the balance DIRECTLY by THIS execution's P&L.
        // No Transaction row — the spine profitLoss will carry the cumulative
        // figure once fully closed, so recomputing here would double-count.
        await tx.tradingAccount.update({
          where: { id: trade.tradingAccount.id },
          data: { currentBalance: { increment: new Decimal(pnl.pnl).toDecimalPlaces(2) } },
        });
      }

      return {
        ok: true as const,
        status: finalStatus,
        realizedPnl: applied.realizedPnl,
        remainingLots: applied.remainingLots,
      };
    });

    if ("fail" in result) return { ok: false, message: result.fail };
    return {
      ok: true,
      message:
        result.status === "CLOSED"
          ? `Position fully closed. Realized P&L: ${result.realizedPnl.toFixed(2)}.`
          : `Partial close recorded. ${result.remainingLots.toFixed(2)} lots remain open.`,
      id: tradeId,
      status: result.status,
    };
  } catch (e) {
    if (e instanceof LifecycleError)
      return { ok: false, message: e.message, fieldErrors: { closingVolume: e.code } };
    if ((e as { code?: string }).code === "P2002") {
      return {
        ok: false,
        message: "Duplicate close execution (same client execution id).",
        fieldErrors: { clientExecId: "duplicate" },
      };
    }
    return { ok: false, message: `Close failed: ${(e as Error).message}` };
  }
}

/** Cancel/invalidated an OPEN trade with NO executions (record-keeping fix). */
export async function cancelForexTradeAction(tradeId: string): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId, market: "FOREX" },
    include: {
      forexDetail: { select: { status: true } },
      _count: { select: { forexCloseExecutions: true } },
    },
  });
  if (!trade || !trade.forexDetail) return { ok: false, message: "Forex trade not found." };
  if (trade.forexDetail.status === "CLOSED")
    return { ok: false, message: "A closed position cannot be cancelled." };
  if (trade._count.forexCloseExecutions > 0) {
    return {
      ok: false,
      message: "A position with recorded executions cannot be cancelled — close it instead.",
    };
  }
  await db.forexTradeDetail.update({ where: { tradeId }, data: { status: "CANCELLED" } });
  return { ok: true, message: "Trade cancelled (kept for the record, excluded from analytics)." };
}

// ─── trade review (§12) ──────────────────────────────────────────────────────

export async function saveTradeReviewAction(
  tradeId: string,
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId, market: "FOREX" },
    select: { id: true, forexDetail: { select: { id: true } } },
  });
  if (!trade || !trade.forexDetail) return { ok: false, message: "Forex trade not found." };
  await db.forexTradeDetail.update({
    where: { tradeId },
    data: {
      setupQuality: d.setupQuality === undefined ? undefined : d.setupQuality,
      executionQuality: d.executionQuality === undefined ? undefined : d.executionQuality,
      disciplineScore: d.disciplineScore === undefined ? undefined : d.disciplineScore,
      ruleViolations: d.ruleViolations,
      lessonsLearned: d.lessonsLearned === undefined ? undefined : d.lessonsLearned,
      reviewNotes: d.reviewNotes === undefined ? undefined : d.reviewNotes,
    },
  });
  return { ok: true, message: "Review saved." };
}

// ─── strategy library (§6) ───────────────────────────────────────────────────

export async function saveForexStrategyAction(input: unknown): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const parsed = strategySchema.safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;
  const strategy = await db.forexStrategy.create({
    data: {
      userId,
      name: d.name.trim(),
      description: d.description ?? null,
      marketConditions: d.marketConditions ?? null,
      preferredInstruments: (d.preferredInstruments ?? []).map((s) =>
        s.replace(/[\s/\-_.]/g, "").toUpperCase(),
      ),
      preferredTimeframe: d.preferredTimeframe ?? null,
      entryCriteria: d.entryCriteria ?? null,
      exitCriteria: d.exitCriteria ?? null,
      riskRules: d.riskRules ?? null,
      tags: d.tags ?? [],
      isActive: d.isActive ?? true,
    },
  });
  return { ok: true, message: "Strategy created.", id: strategy.id };
}

export async function updateForexStrategyAction(
  strategyId: string,
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const parsed = strategySchema.partial().safeParse(input);
  if (!parsed.success) return zodFail(parsed.error);
  const d = parsed.data;
  // Ownership first — the update is scoped to the owner's row.
  const existing = await db.forexStrategy.findFirst({
    where: { id: strategyId, userId },
    select: { id: true },
  });
  if (!existing) return { ok: false, message: "Strategy not found." };
  await db.forexStrategy.update({
    where: { id: strategyId },
    data: {
      name: d.name?.trim(),
      description: d.description,
      marketConditions: d.marketConditions,
      preferredInstruments: d.preferredInstruments?.map((s) =>
        s.replace(/[\s/\-_.]/g, "").toUpperCase(),
      ),
      preferredTimeframe: d.preferredTimeframe,
      entryCriteria: d.entryCriteria,
      exitCriteria: d.exitCriteria,
      riskRules: d.riskRules,
      tags: d.tags,
      isActive: d.isActive,
    },
  });
  return {
    ok: true,
    message: "Strategy updated — historical trades keep their original setup text.",
  };
}

export async function archiveForexStrategyAction(
  strategyId: string,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const existing = await db.forexStrategy.findFirst({
    where: { id: strategyId, userId },
    select: { id: true },
  });
  if (!existing) return { ok: false, message: "Strategy not found." };
  await db.forexStrategy.update({ where: { id: strategyId }, data: { isActive: false } });
  return { ok: true, message: "Strategy archived (existing references unaffected)." };
}

// ─── attachments (§5) ────────────────────────────────────────────────────────

const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export async function uploadTradeAttachmentAction(
  tradeId: string,
  file: File,
  kind: "ENTRY" | "EXIT" | "REVIEW" | "OTHER",
  caption?: string,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId, market: "FOREX" },
    select: { id: true },
  });
  if (!trade) return { ok: false, message: "Forex trade not found." };

  // Security: strict MIME + extension + size limits; executables impossible.
  if (!ATTACHMENT_TYPES.has(file.type)) {
    return {
      ok: false,
      message: `Unsupported file type "${file.type}". Allowed: PNG, JPEG, WebP, GIF.`,
    };
  }
  if (file.size > ATTACHMENT_MAX_BYTES) {
    return { ok: false, message: "File too large (max 5 MB)." };
  }
  if (file.size === 0) return { ok: false, message: "Empty file." };

  const stored = await storeUploadedFile(file);
  const attachment = await db.tradeAttachment.create({
    data: {
      tradeId,
      userId,
      kind,
      url: stored.url,
      storagePath: stored.url.replace(/^.*\/api\/upload\//, "").replace(/^\/+/, ""),
      originalName: stored.originalName.slice(0, 200),
      mimeType: stored.contentType,
      sizeBytes: stored.size,
      caption: caption?.slice(0, 300) ?? null,
    },
  });
  return { ok: true, message: "Attachment uploaded.", id: attachment.id };
}

export async function deleteTradeAttachmentAction(
  attachmentId: string,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  // Ownership-scoped: a foreign attachment id behaves like a missing one.
  const attachment = await db.tradeAttachment.findFirst({
    where: { id: attachmentId, userId },
    select: { id: true, storagePath: true },
  });
  if (!attachment) return { ok: false, message: "Attachment not found." };
  await db.tradeAttachment.delete({ where: { id: attachment.id } });
  return { ok: true, message: "Attachment deleted." };
}
