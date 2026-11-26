/**
 * Phase 8 — Event detail + revision history API (GET /api/forex/calendar/events/[id]).
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { getCalendarEventDetail } from "@/server/lib/calendar/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await ctx.params;
  const event = await getCalendarEventDetail(id);
  if (!event) {
    return NextResponse.json({ ok: false, message: "Event not found." }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    event: {
      ...event,
      scheduledAt: event.scheduledAt.toISOString(),
      previousValue: event.previousValue?.toString() ?? null,
      forecastValue: event.forecastValue?.toString() ?? null,
      actualValue: event.actualValue?.toString() ?? null,
      sourceUpdatedAt: event.sourceUpdatedAt?.toISOString() ?? null,
      updatedAt: event.updatedAt.toISOString(),
      createdAt: event.createdAt.toISOString(),
      revisions: event.revisions.map((r) => ({
        id: r.id,
        field: r.field,
        oldValue: r.oldValue,
        newValue: r.newValue,
        source: r.source,
        createdAt: r.createdAt.toISOString(),
      })),
    },
  });
}
