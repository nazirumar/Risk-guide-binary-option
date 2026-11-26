"use server";

/**
 * Phase 9 — Setup intelligence server actions (spec §12/§14).
 *
 * All scoring/risk evaluation is SERVER-side; the client submits evidence and
 * profile configuration only. Every action verifies ownership, validates input
 * with Zod, rate-limits engine-touching operations and audits mutations.
 */
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import {
  DEFAULT_PROFILES,
  parseSetupProfile,
  setupProfileBaseSchema,
  setupProfileConfigSchema,
  setupProfileSchema,
} from "@/lib/setup-intel/profiles";
import { runSetupEvaluation } from "@/server/lib/setup-intel/evaluate";

// ─── Evaluation (§9) ─────────────────────────────────────────────────────────

export async function evaluateSetupAction(rawRequest: unknown) {
  const { userId } = await requireUser();
  const limit = await rateLimit(`setup-eval:${userId}`, 20, 600);
  if (!limit.success) {
    return {
      ok: false as const,
      code: "RATE_LIMIT" as const,
      message: "Evaluation rate limit reached — try again shortly.",
    };
  }
  const outcome = await runSetupEvaluation(userId, rawRequest);
  if (outcome.ok) revalidatePath("/app/forex-planner");
  return outcome;
}

// ─── Profile management (§6) ─────────────────────────────────────────────────

const profileIdSchema = z.string().cuid();

export async function listSetupProfilesAction() {
  const { userId } = await requireUser();
  const rows = await db.setupEvalProfile.findMany({
    where: { userId, isArchived: false },
    orderBy: [{ createdAt: "asc" }],
  });
  const templates = DEFAULT_PROFILES.map((p) => ({ ...p, isTemplate: true, id: null }));
  const stored = rows.map((r) => ({
    id: r.id,
    name: r.name,
    strategyType: r.strategyType,
    weights: r.weights,
    config: r.config,
    isTemplate: false,
  }));
  return { ok: true as const, profiles: [...templates, ...stored] };
}

export async function createSetupProfileAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = setupProfileSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false as const, message: parsed.error.issues[0]?.message ?? "Invalid profile." };
  }
  const existing = await db.setupEvalProfile.findFirst({
    where: { userId, name: parsed.data.name, isArchived: false },
  });
  if (existing)
    return { ok: false as const, message: `A profile named "${parsed.data.name}" already exists.` };
  const row = await db.setupEvalProfile.create({
    data: {
      userId,
      name: parsed.data.name,
      strategyType: parsed.data.strategyType,
      weights: JSON.parse(JSON.stringify(parsed.data.weights)),
      config: JSON.parse(JSON.stringify(parsed.data.config)),
    },
  });
  await db.auditLog.create({
    data: {
      userId,
      action: "SETUP_PROFILE_CREATED",
      entity: "SetupEvalProfile",
      entityId: row.id,
      meta: JSON.parse(JSON.stringify({ strategyType: row.strategyType })) as Prisma.InputJsonValue,
    },
  });
  revalidatePath("/app/forex-planner");
  return { ok: true as const, id: row.id, message: `Profile "${row.name}" created.` };
}

const profileUpdateSchema = setupProfileBaseSchema
  .extend({ id: profileIdSchema })
  .transform((p) => ({ ...p, config: setupProfileConfigSchema.parse(p.config ?? {}) }));

export async function updateSetupProfileAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = profileUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false as const,
      message: parsed.error.issues[0]?.message ?? "Invalid profile update.",
    };
  }
  const row = await db.setupEvalProfile.findFirst({
    where: { id: parsed.data.id, userId, isArchived: false },
  });
  if (!row) return { ok: false as const, message: "Profile not found (or not yours)." };
  const clash = await db.setupEvalProfile.findFirst({
    where: { userId, name: parsed.data.name, isArchived: false, id: { not: row.id } },
  });
  if (clash)
    return { ok: false as const, message: `Another profile named "${parsed.data.name}" exists.` };
  await db.setupEvalProfile.update({
    where: { id: row.id },
    data: {
      name: parsed.data.name,
      strategyType: parsed.data.strategyType,
      weights: JSON.parse(JSON.stringify(parsed.data.weights)),
      config: JSON.parse(JSON.stringify(parsed.data.config)),
    },
  });
  await db.auditLog.create({
    data: { userId, action: "SETUP_PROFILE_UPDATED", entity: "SetupEvalProfile", entityId: row.id },
  });
  revalidatePath("/app/forex-planner");
  return { ok: true as const, message: `Profile "${parsed.data.name}" updated.` };
}

export async function duplicateSetupProfileAction(rawId: unknown) {
  const { userId } = await requireUser();
  const id = profileIdSchema.safeParse(rawId);
  if (!id.success) return { ok: false as const, message: "Invalid profile id." };
  const row = await db.setupEvalProfile.findFirst({
    where: { id: id.data, userId, isArchived: false },
  });
  if (!row) return { ok: false as const, message: "Profile not found (or not yours)." };
  const name = `${row.name} (copy)`;
  const clash = await db.setupEvalProfile.findFirst({ where: { userId, name, isArchived: false } });
  if (clash) return { ok: false as const, message: "A copy already exists — rename it first." };
  const copy = await db.setupEvalProfile.create({
    data: {
      userId,
      name,
      strategyType: row.strategyType,
      weights: row.weights as Prisma.InputJsonValue,
      config: row.config as Prisma.InputJsonValue,
    },
  });
  await db.auditLog.create({
    data: {
      userId,
      action: "SETUP_PROFILE_DUPLICATED",
      entity: "SetupEvalProfile",
      entityId: copy.id,
      meta: JSON.parse(JSON.stringify({ from: row.id })) as Prisma.InputJsonValue,
    },
  });
  revalidatePath("/app/forex-planner");
  return { ok: true as const, id: copy.id, message: `Profile duplicated as "${name}".` };
}

export async function archiveSetupProfileAction(rawId: unknown) {
  const { userId } = await requireUser();
  const id = profileIdSchema.safeParse(rawId);
  if (!id.success) return { ok: false as const, message: "Invalid profile id." };
  const row = await db.setupEvalProfile.findFirst({
    where: { id: id.data, userId, isArchived: false },
  });
  if (!row) return { ok: false as const, message: "Profile not found (or not yours)." };
  await db.setupEvalProfile.update({ where: { id: row.id }, data: { isArchived: true } });
  await db.auditLog.create({
    data: {
      userId,
      action: "SETUP_PROFILE_ARCHIVED",
      entity: "SetupEvalProfile",
      entityId: row.id,
    },
  });
  revalidatePath("/app/forex-planner");
  return { ok: true as const, message: `Profile "${row.name}" archived.` };
}

/** Restore-defaults: re-creates the shipped templates as owned copies (§6). */
export async function restoreDefaultProfilesAction() {
  const { userId } = await requireUser();
  let created = 0;
  for (const template of DEFAULT_PROFILES) {
    const existing = await db.setupEvalProfile.findFirst({
      where: { userId, name: template.name, isArchived: false },
    });
    if (existing) continue;
    await db.setupEvalProfile.create({
      data: {
        userId,
        name: template.name,
        strategyType: template.strategyType,
        weights: JSON.parse(JSON.stringify(template.weights)),
        config: JSON.parse(JSON.stringify(template.config)),
      },
    });
    created++;
  }
  await db.auditLog.create({
    data: {
      userId,
      action: "SETUP_PROFILES_RESTORED",
      entity: "SetupEvalProfile",
      entityId: userId,
      meta: JSON.parse(JSON.stringify({ created })) as Prisma.InputJsonValue,
    },
  });
  revalidatePath("/app/forex-planner");
  return {
    ok: true as const,
    message: `Restored ${created} default profile(s) (existing ones left untouched).`,
  };
}

// ─── History & snapshots (§11) ───────────────────────────────────────────────

const historySchema = z.object({
  planId: z.string().cuid().optional(),
  page: z.number().int().min(1).max(1000).optional(),
  pageSize: z.number().int().min(1).max(50).optional(),
});

export async function getSetupEvaluationHistoryAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = historySchema.safeParse(raw ?? {});
  if (!parsed.success) return { ok: false as const, message: "Invalid history request." };
  const page = parsed.data.page ?? 1;
  const pageSize = parsed.data.pageSize ?? 20;
  const where = { userId, ...(parsed.data.planId ? { planId: parsed.data.planId } : {}) };
  const [rows, total] = await Promise.all([
    db.setupEvaluation.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        symbol: true,
        direction: true,
        classification: true,
        outcome: true,
        overallScore: true,
        evaluatedAt: true,
        profileSnapshot: true,
        planId: true,
        engineVersion: true,
      },
    }),
    db.setupEvaluation.count({ where }),
  ]);
  return {
    ok: true as const,
    total,
    page,
    pageSize,
    evaluations: rows.map((r) => ({
      ...r,
      overallScore: r.overallScore.toString(),
      evaluatedAt: r.evaluatedAt.toISOString(),
      profileName: (r.profileSnapshot as { name?: string } | null)?.name ?? null,
    })),
  };
}

export async function getSetupEvaluationDetailAction(rawId: unknown) {
  const { userId } = await requireUser();
  const id = profileIdSchema.safeParse(rawId);
  if (!id.success) return { ok: false as const, message: "Invalid evaluation id." };
  const row = await db.setupEvaluation.findFirst({ where: { id: id.data, userId } });
  if (!row) return { ok: false as const, message: "Evaluation not found (or not yours)." };
  return {
    ok: true as const,
    evaluation: {
      ...row,
      overallScore: row.overallScore.toString(),
      evaluatedAt: row.evaluatedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    },
  };
}

// Re-export the runner type for the client (server action result shape).
export type { EvaluateSetupOutcome, EvaluateSetupFailure } from "@/server/lib/setup-intel/evaluate";
