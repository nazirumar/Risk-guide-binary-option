/**
 * Phase 8 — Calendar events API (GET /api/forex/calendar/events, spec §14).
 *
 * Auth: requireUser() session. Shared calendar data (provider-licensed rows
 * are not per-user, §13). Server-side validation + pagination + a hard 60-day
 * range cap — unbounded historical datasets are never returned.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { listCalendarEvents } from "@/server/lib/calendar/service";
import type { EconomicEventStatus, EconomicImpact } from "@/lib/calendar/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  await requireUser();
  const url = new URL(request.url);

  const from = parseDate(url.searchParams.get("from"));
  const to = parseDate(url.searchParams.get("to"));
  if (!from || !to) {
    return NextResponse.json(
      { ok: false, message: "`from` and `to` ISO dates are required." },
      { status: 400 },
    );
  }
  const impact = parseEnum<EconomicImpact>(url.searchParams.get("impact"), [
    "LOW",
    "MEDIUM",
    "HIGH",
    "UNKNOWN",
  ]);
  const status = parseEnum<EconomicEventStatus>(url.searchParams.get("status"), [
    "SCHEDULED",
    "UPCOMING",
    "RELEASED",
    "DELAYED",
    "CANCELLED",
    "REVISED",
    "UNKNOWN",
  ]);
  const currency = url.searchParams.get("currency");
  const category = url.searchParams.get("category");
  const page = Number(url.searchParams.get("page") ?? "1");
  const pageSize = Number(url.searchParams.get("pageSize") ?? "100");

  try {
    const result = await listCalendarEvents({
      from,
      to,
      currency: currency ? currency.toUpperCase() : null,
      impact,
      status,
      category: category ?? null,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 100,
    });
    return NextResponse.json({
      ok: true,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      events: result.rows.map(serializeEvent),
    });
  } catch (e) {
    return NextResponse.json({ ok: false, message: (e as Error).message }, { status: 400 });
  }
}

function parseDate(raw: string | null): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseEnum<T extends string>(raw: string | null, allowed: readonly T[]): T | null {
  if (!raw) return null;
  const up = raw.toUpperCase() as T;
  return allowed.includes(up) ? up : null;
}

function serializeEvent(e: {
  id: string;
  provider: string;
  providerEventId: string;
  eventName: string;
  country: string;
  currency: string;
  category: string | null;
  scheduledAt: Date;
  impact: string;
  previousValue: unknown;
  forecastValue: unknown;
  actualValue: unknown;
  unit: string | null;
  status: string;
  affectedInstruments: string[];
  description: string | null;
  sourceUpdatedAt: Date | null;
  updatedAt: Date;
}) {
  return {
    id: e.id,
    provider: e.provider,
    eventName: e.eventName,
    country: e.country,
    currency: e.currency,
    category: e.category,
    scheduledAt: e.scheduledAt.toISOString(),
    impact: e.impact,
    previousValue: e.previousValue?.toString() ?? null,
    forecastValue: e.forecastValue?.toString() ?? null,
    actualValue: e.actualValue?.toString() ?? null,
    unit: e.unit,
    status: e.status,
    affectedInstruments: e.affectedInstruments,
    description: e.description,
    sourceUpdatedAt: e.sourceUpdatedAt?.toISOString() ?? null,
    updatedAt: e.updatedAt.toISOString(),
  };
}
