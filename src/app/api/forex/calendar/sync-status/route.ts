/**
 * Phase 8 — Calendar synchronization status API (GET /api/forex/calendar/sync-status).
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { getCalendarSyncStatus } from "@/server/lib/calendar/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  await requireUser();
  const status = await getCalendarSyncStatus();
  return NextResponse.json({
    ok: true,
    ...status,
    providerConfigured: Boolean(process.env.CALENDAR_PROVIDER?.trim()),
    dataLabel: status.providers.some((p) => p.provider === "MOCK")
      ? "MOCK (test fixture — never live data)"
      : status.providers.some((p) => p.provider === "CSV")
        ? "CSV import + manual entries"
        : "Manual entries only",
  });
}
