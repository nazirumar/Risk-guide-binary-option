/**
 * Phase 8 — Calendar synchronization (spec §10/§12).
 *
 * Upserts provider rows into the SHARED EconomicEvent table with:
 *   - dedupe via the (provider, providerEventId) unique key;
 *   - revision detection: any changed field appends an EconomicEventRevision
 *     row (old → new) and never silently overwrites history (§12);
 *   - retry with backoff for retryable provider errors (timeout/rate-limit);
 *   - provider health bookkeeping (CalendarSyncState) — downtime, last error,
 *     last success, request counter;
 *   - deterministic generated ids for CSV/manual rows so re-imports upsert.
 *
 * Values used by SAVED TRADE PLANS are snapshotted on the plan (§9) — revisions
 * recorded here never rewrite a historical evaluation.
 */
import { db } from "@/lib/db";
import Decimal from "decimal.js";
import type { CalendarProvider, CalendarProviderEvent, CalendarFetchResult } from "@/lib/calendar";
import { csvProviderEventId } from "@/lib/calendar";

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 400;

export interface SyncOutcome {
  ok: boolean;
  provider: string;
  fetched: number;
  imported: number;
  updated: number;
  revisionsRecorded: number;
  cancelledMarked: number;
  error?: string;
  errorCode?: string;
  attempts: number;
}

const COMPARABLE_FIELDS = [
  "scheduledAt",
  "previousValue",
  "forecastValue",
  "actualValue",
  "impact",
  "status",
  "eventName",
] as const;

/** Manual event id — deterministic per name/currency/time (manual edits upsert). */
export function manualProviderEventId(
  eventName: string,
  currency: string,
  scheduledAtIso: string,
): string {
  return csvProviderEventId(eventName, currency, scheduledAtIso); // same scheme, different provider column
}

/**
 * Synchronize a provider window into the shared table. Caller bounds the
 * range (cron: rolling week; manual refresh: same). Never throws — failures
 * are recorded on CalendarSyncState and returned.
 */
export async function synchronizeCalendar(
  provider: CalendarProvider,
  range: { from: Date; to: Date },
): Promise<SyncOutcome> {
  const outcome: SyncOutcome = {
    ok: false,
    provider: provider.name,
    fetched: 0,
    imported: 0,
    updated: 0,
    revisionsRecorded: 0,
    cancelledMarked: 0,
    attempts: 0,
  };
  await touchSyncState(provider.name, { lastAttemptAt: new Date() });

  let result: CalendarFetchResult | null = null;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    outcome.attempts = attempt;
    result = await provider.fetchEvents({
      from: range.from.toISOString(),
      to: range.to.toISOString(),
    });
    if (result.ok) break;
    if (!result.error.retryable || attempt > MAX_RETRIES) break;
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
  }

  if (!result || !result.ok) {
    const error =
      result && !result.ok
        ? result.error
        : { code: "PROVIDER_UNAVAILABLE", message: "No provider result" };
    await recordSyncFailure(provider.name, `${error.code}: ${error.message}`);
    return { ...outcome, ok: false, error: error.message, errorCode: error.code };
  }

  outcome.fetched = result.events.length;
  for (const row of result.events) {
    const r = await upsertEvent(provider.name, row);
    if (r.result === "imported") outcome.imported++;
    else if (r.result === "updated" || r.result === "cancelled") outcome.updated++;
    outcome.revisionsRecorded += r.changes;
    if (r.result === "cancelled") outcome.cancelledMarked++;
  }

  await db.calendarSyncState.upsert({
    where: { provider: provider.name },
    create: {
      provider: provider.name,
      lastSuccessAt: new Date(),
      lastAttemptAt: new Date(),
      eventsImported: outcome.imported + outcome.updated,
      requestsToday: 1,
    },
    update: {
      lastSuccessAt: new Date(),
      lastAttemptAt: new Date(),
      lastErrorAt: null,
      lastError: null,
      eventsImported: { increment: outcome.imported + outcome.updated },
      requestsToday: { increment: 1 },
    },
  });
  return { ...outcome, ok: true };
}

/**
 * Upsert ONE provider row with revision detection. Returns what happened.
 */
export interface UpsertOutcome {
  result: "imported" | "updated" | "unchanged" | "invalid" | "cancelled";
  changes: number;
}

export async function upsertEvent(
  provider: string,
  row: CalendarProviderEvent,
  source = `sync:${provider}`,
): Promise<UpsertOutcome> {
  const scheduledAt = new Date(row.scheduledAt);
  if (Number.isNaN(scheduledAt.getTime())) return { result: "invalid", changes: 0 };
  if (!row.eventName || !/^[A-Z]{3}$/.test(row.currency)) return { result: "invalid", changes: 0 };

  const existing = await db.economicEvent.findUnique({
    where: { provider_providerEventId: { provider, providerEventId: row.providerEventId } },
  });
  if (!existing) {
    await db.economicEvent.create({
      data: {
        provider,
        providerEventId: row.providerEventId,
        eventName: row.eventName,
        country: row.country,
        currency: row.currency,
        category: row.category,
        scheduledAt,
        impact: row.impact,
        previousValue: row.previousValue,
        forecastValue: row.forecastValue,
        actualValue: row.actualValue,
        unit: row.unit,
        status: row.status,
        affectedInstruments: row.affectedInstruments,
        description: row.description,
        sourceUpdatedAt: row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt) : null,
      },
    });
    await db.economicEventRevision.create({
      data: {
        eventId: (await findId(provider, row.providerEventId))!,
        field: "CREATED",
        oldValue: null,
        newValue: row.eventName,
        source,
      },
    });
    return { result: "imported", changes: 1 };
  }

  // Revision detection (§12): compare every tracked field.
  const changes: { field: string; oldValue: string | null; newValue: string | null }[] = [];
  const stamp = (v: Date | null) => (v == null ? null : v.toISOString());
  const compared: Record<(typeof COMPARABLE_FIELDS)[number], string | null> = {
    scheduledAt: stamp(existing.scheduledAt),
    previousValue: existing.previousValue?.toString() ?? null,
    forecastValue: existing.forecastValue?.toString() ?? null,
    actualValue: existing.actualValue?.toString() ?? null,
    impact: existing.impact,
    status: existing.status,
    eventName: existing.eventName,
  };
  const incoming: Record<string, string | null> = {
    scheduledAt: scheduledAt.toISOString(),
    previousValue: row.previousValue,
    forecastValue: row.forecastValue,
    actualValue: row.actualValue,
    impact: row.impact,
    status: row.status,
    eventName: row.eventName,
  };
  for (const field of COMPARABLE_FIELDS) {
    if (!changed(compared[field] ?? null, incoming[field] ?? null)) continue;
    changes.push({ field, oldValue: compared[field] ?? null, newValue: incoming[field] ?? null });
  }
  if (changes.length === 0) return { result: "unchanged", changes: 0 };

  await db.$transaction(async (tx) => {
    await tx.economicEvent.update({
      where: { id: existing.id },
      data: {
        scheduledAt,
        impact: row.impact,
        previousValue: row.previousValue,
        forecastValue: row.forecastValue,
        actualValue: row.actualValue,
        status: row.status,
        eventName: row.eventName,
        country: row.country,
        category: row.category,
        unit: row.unit,
        affectedInstruments: row.affectedInstruments,
        description: row.description,
        sourceUpdatedAt: row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt) : null,
      },
    });
    await tx.economicEventRevision.createMany({
      data: changes.map((c) => ({
        eventId: existing.id,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        source,
      })),
    });
  });
  if (row.status === "CANCELLED") return { result: "cancelled", changes: changes.length };
  return { result: "updated", changes: changes.length };
}

/**
 * Field-level change detection. Numeric fields compare by VALUE (Decimal
 * equality) — a formatting-only difference (4 vs 4.0) is NOT a revision.
 */
function changed(oldValue: string | null, newValue: string | null): boolean {
  if (oldValue === newValue) return false;
  if (oldValue == null || newValue == null) return true;
  const oldDec = asDecimal(oldValue);
  const newDec = asDecimal(newValue);
  if (oldDec && newDec) return !oldDec.equals(newDec);
  return true;
}

function asDecimal(v: string): Decimal | null {
  try {
    const d = new Decimal(v);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

async function findId(provider: string, providerEventId: string): Promise<string | null> {
  const row = await db.economicEvent.findUnique({
    where: { provider_providerEventId: { provider, providerEventId } },
    select: { id: true },
  });
  return row?.id ?? null;
}

async function touchSyncState(provider: string, data: { lastAttemptAt: Date }) {
  await db.calendarSyncState.upsert({
    where: { provider },
    create: { provider, lastAttemptAt: data.lastAttemptAt },
    update: { lastAttemptAt: data.lastAttemptAt },
  });
}

async function recordSyncFailure(provider: string, error: string) {
  await db.calendarSyncState.upsert({
    where: { provider },
    create: { provider, lastAttemptAt: new Date(), lastErrorAt: new Date(), lastError: error },
    update: { lastAttemptAt: new Date(), lastErrorAt: new Date(), lastError: error },
  });
}
