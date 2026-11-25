"use server";

/**
 * Phase 8 — Economic calendar & news-risk server actions (spec §7/§10/§13/§14).
 *
 * Security: every action verifies ownership (requireUser), validates input
 * server-side, rate-limits provider-touching operations and writes AuditLog
 * rows. Calendar EVENTS are shared rows; personal settings/rules stay
 * per-user; no provider credentials exist in this phase and none reach the
 * browser (none are stored at all — documented seam for a future provider).
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import { parseEconomicEventsCsv, ECONOMIC_EVENTS_CSV_TEMPLATE } from "@/lib/calendar/csv";
import {
  getNewsRiskSettings,
  saveNewsRiskSettings,
  getCalendarSyncStatus,
  evaluateNewsRiskForInstrument,
  newsSnapshotForPlan,
} from "@/server/lib/calendar/service";
import { manualProviderEventId, upsertEvent } from "@/server/lib/calendar/sync";
import { newsRiskConfigSchema } from "@/lib/calendar/defaults";

export interface CalendarActionOk {
  ok: true;
  message: string;
  stats?: { imported: number; updated: number; revisions: number; cancelled: number };
}
export interface CalendarActionFail {
  ok: false;
  message: string;
  errors?: { line: number; message: string }[];
}

// ─── CSV import (§3/§10) ─────────────────────────────────────────────────────

const csvImportSchema = z.object({
  csv: z.string().min(10).max(2_000_000),
});

/**
 * Validated CSV import into the SHARED calendar (provider "CSV", provenance =
 * importing user). Idempotent per (name, currency, scheduledAt). Bad rows are
 * REPORTED, never silently dropped; nothing is imported when any row fails
 * (all-or-nothing keeps the calendar trustworthy).
 */
export async function importEconomicEventsCsvAction(
  rawInput: unknown,
): Promise<CalendarActionOk | CalendarActionFail> {
  const { userId } = await requireUser();
  const limit = await rateLimit(`calendar-import:${userId}`, 10, 600);
  if (!limit.success) return { ok: false, message: "Too many imports — try again later." };

  const parsed = csvImportSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, message: "CSV payload invalid or too large." };

  const result = parseEconomicEventsCsv(parsed.data.csv, "CSV");
  if (!result.ok) {
    return {
      ok: false,
      message: `Import rejected — ${result.errors.length} invalid row(s). Nothing was imported (all-or-nothing).`,
      errors: result.errors.slice(0, 50),
    };
  }
  if (result.events.length === 0) {
    return { ok: false, message: "No event rows found.", errors: result.errors };
  }

  let imported = 0;
  let updated = 0;
  let revisions = 0;
  for (const row of result.events) {
    const outcome = await upsertEvent("CSV", row, `csv-import:${userId}`);
    if (outcome.result === "imported") imported++;
    else if (outcome.result === "updated" || outcome.result === "cancelled") updated++;
    revisions += outcome.changes;
  }

  await db.calendarSyncState.upsert({
    where: { provider: "CSV" },
    create: {
      provider: "CSV",
      lastSuccessAt: new Date(),
      lastAttemptAt: new Date(),
      eventsImported: imported + updated,
      requestsToday: 1,
    },
    update: {
      lastSuccessAt: new Date(),
      lastAttemptAt: new Date(),
      lastErrorAt: null,
      lastError: null,
      eventsImported: { increment: imported + updated },
      requestsToday: { increment: 1 },
    },
  });
  await db.auditLog.create({
    data: {
      userId,
      action: "CALENDAR_CSV_IMPORTED",
      entity: "EconomicEvent",
      entityId: "csv-import",
      meta: JSON.parse(JSON.stringify({ imported, updated, revisions })),
    },
  });
  revalidatePath("/app/forex-calendar");
  revalidatePath("/app/forex-planner");
  return {
    ok: true,
    message: `Imported ${imported} new event(s), updated ${updated} (with ${revisions} revision row(s)). Source labeled "CSV import".`,
    stats: { imported, updated, revisions, cancelled: 0 },
  };
}

/** The import template for the UI download button. */
export async function getCalendarCsvTemplateAction(): Promise<{ ok: true; csv: string }> {
  await requireUser();
  return { ok: true, csv: ECONOMIC_EVENTS_CSV_TEMPLATE };
}

// ─── Manual event creation (§3) ──────────────────────────────────────────────

const manualEventSchema = z.object({
  eventName: z.string().min(2).max(200),
  country: z.string().min(2).max(80),
  currency: z.string().length(3),
  scheduledAt: z
    .string()
    .refine((v) => !Number.isNaN(new Date(v).getTime()) && /Z|[+-]\d{2}:\d{2}$/.test(v.trim()), {
      message: "Use an ISO-8601 timestamp WITH an explicit UTC offset.",
    }),
  impact: z.enum(["LOW", "MEDIUM", "HIGH", "UNKNOWN"]),
  status: z
    .enum(["SCHEDULED", "UPCOMING", "RELEASED", "DELAYED", "CANCELLED", "REVISED", "UNKNOWN"])
    .default("SCHEDULED"),
  previousValue: z
    .string()
    .regex(/^[+-]?\d+(\.\d+)?$/)
    .optional()
    .nullable(),
  forecastValue: z
    .string()
    .regex(/^[+-]?\d+(\.\d+)?$/)
    .optional()
    .nullable(),
  actualValue: z
    .string()
    .regex(/^[+-]?\d+(\.\d+)?$/)
    .optional()
    .nullable(),
  unit: z.string().max(20).optional().nullable(),
  category: z.string().max(40).optional().nullable(),
  description: z.string().max(2000).optional().nullable(),
});

export async function createManualCalendarEventAction(
  rawInput: unknown,
): Promise<CalendarActionOk | CalendarActionFail> {
  const { userId } = await requireUser();
  const limit = await rateLimit(`calendar-manual:${userId}`, 30, 600);
  if (!limit.success) return { ok: false, message: "Too many manual events — try again later." };

  const parsed = manualEventSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Validation failed." };
  }
  const d = parsed.data;
  const scheduledAt = new Date(d.scheduledAt);
  const row = {
    providerEventId: manualProviderEventId(
      d.eventName,
      d.currency.toUpperCase(),
      scheduledAt.toISOString(),
    ),
    eventName: d.eventName,
    country: d.country,
    currency: d.currency.toUpperCase(),
    scheduledAt: scheduledAt.toISOString(),
    impact: d.impact,
    previousValue: d.previousValue ?? null,
    forecastValue: d.forecastValue ?? null,
    actualValue: d.actualValue ?? null,
    unit: d.unit ?? null,
    status: d.status,
    category: (d.category as never) ?? null,
    affectedInstruments: [] as string[],
    description: d.description ?? null,
    sourceUpdatedAt: null,
  };
  const outcome = await upsertEvent("MANUAL", row, `manual:${userId}`);
  await db.auditLog.create({
    data: {
      userId,
      action: "CALENDAR_MANUAL_EVENT",
      entity: "EconomicEvent",
      entityId: row.providerEventId,
      meta: JSON.parse(JSON.stringify({ outcome: outcome.result })),
    },
  });
  revalidatePath("/app/forex-calendar");
  return {
    ok: true,
    message: `Manual event saved (source labeled "MANUAL").`,
    stats: {
      imported: outcome.result === "imported" ? 1 : 0,
      updated: outcome.result === "updated" ? 1 : 0,
      revisions: outcome.changes,
      cancelled: outcome.result === "cancelled" ? 1 : 0,
    },
  };
}

// ─── Manual refresh (§10) ────────────────────────────────────────────────────

/**
 * Manual provider refresh. With no HTTP provider configured this reports the
 * honest state (manual/CSV-only calendar) instead of pretending to refresh.
 * The MOCK provider exists only for tests and is never wired here.
 */
export async function refreshCalendarAction(): Promise<CalendarActionOk | CalendarActionFail> {
  const { userId } = await requireUser();
  const limit = await rateLimit(`calendar-refresh:${userId}`, 6, 600);
  if (!limit.success) return { ok: false, message: "Refresh rate limit — try again later." };

  const providerName = process.env.CALENDAR_PROVIDER?.trim();
  if (!providerName) {
    return {
      ok: false,
      message:
        "No calendar provider is configured (CALENDAR_PROVIDER unset). This calendar is built from CSV imports and manual entries — import data on the Calendar page, or see docs/intelligence/ECONOMIC_CALENDAR_PROVIDER_SETUP.md to connect a provider.",
    };
  }
  // A future HTTP provider would be resolved here via resolveCalendarProvider().
  return {
    ok: false,
    message: `Provider "${providerName}" is not implemented in this build — see the provider setup documentation.`,
  };
}

export async function getCalendarSyncStatusAction() {
  await requireUser();
  return getCalendarSyncStatus();
}

// ─── News-risk settings (§7/§13 personal) ────────────────────────────────────

export async function saveNewsRiskSettingsAction(
  rawConfig: unknown,
): Promise<CalendarActionOk | CalendarActionFail> {
  const { userId } = await requireUser();
  const parsed = newsRiskConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Invalid news-risk configuration.",
    };
  }
  await saveNewsRiskSettings(userId, parsed.data);
  revalidatePath("/app/forex-calendar");
  revalidatePath("/app/forex-planner");
  return { ok: true, message: "News-risk settings saved." };
}

export async function getNewsRiskSettingsAction() {
  const { userId } = await requireUser();
  const config = await getNewsRiskSettings(userId);
  return { ok: true as const, config: JSON.parse(JSON.stringify(config)) };
}

// ─── Planner news preview + snapshot (§9) ────────────────────────────────────

const newsPreviewSchema = z.object({
  symbol: z.string().min(1).max(30),
  plannedEntryTime: z.string().optional().nullable(),
});

/** Live planner preview: news risk at the planned entry time (or now). */
export async function previewPlanNewsAction(rawInput: unknown) {
  const { userId } = await requireUser();
  const parsed = newsPreviewSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false as const, message: "Invalid preview input." };
  const evaluatedAt = parsed.data.plannedEntryTime
    ? new Date(parsed.data.plannedEntryTime)
    : new Date();
  const context = await evaluateNewsRiskForInstrument(userId, parsed.data.symbol, evaluatedAt);
  return {
    ok: true as const,
    symbol: parsed.data.symbol,
    evaluatedAt: evaluatedAt.toISOString(),
    relevance: {
      known: context.known,
      currencies: context.currencies,
      rationale: context.relevanceRationale,
    },
    decision: JSON.parse(JSON.stringify(context.decision)),
  };
}

/** Snapshot helper used by the planner actions at save time. */
export async function buildPlanNewsSnapshot(
  userId: string,
  symbol: string,
  plannedEntryTime: Date | null,
) {
  const context = await evaluateNewsRiskForInstrument(
    userId,
    symbol,
    plannedEntryTime ?? new Date(),
  );
  return {
    snapshot: newsSnapshotForPlan(symbol, context),
    evaluatedAt: (plannedEntryTime ?? new Date()).toISOString(),
  };
}
