import { requireUser } from "@/server/lib/require-user";
import { db } from "@/lib/db";
import {
  getCalendarSyncStatus,
  getNewsRiskSettings,
  listCalendarEvents,
} from "@/server/lib/calendar/service";
import { ForexCalendarClient } from "@/components/forex/ForexCalendarClient";

export const dynamic = "force-dynamic";

/**
 * Phase 8 — Forex Economic Calendar (§5).
 * Server-loaded shared calendar + personal news-risk settings. The source is
 * ALWAYS labeled (CSV/manual/mock/provider) — mock data is never presented as
 * live economic data (§3).
 */
export default async function ForexCalendarPage() {
  const { userId } = await requireUser();

  const now = new Date();
  const from = new Date(now);
  from.setUTCHours(0, 0, 0, 0);
  const to = new Date(from.getTime() + 7 * 86_400_000);

  const [initial, sync, settings] = await Promise.all([
    listCalendarEvents({ from, to, pageSize: 200 }),
    getCalendarSyncStatus(),
    getNewsRiskSettings(userId),
  ]);

  const categories = [
    ...new Set(
      (await db.economicEvent.findMany({ select: { category: true }, distinct: ["category"] }))
        .map((r) => r.category)
        .filter((c): c is string => Boolean(c)),
    ),
  ].sort();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Forex Economic Calendar</h1>
        <p className="text-sm text-muted-foreground">
          Scheduled economic events with impact levels, forecasts and actuals — decision support for
          news-risk planning. The calendar never predicts market direction, and its data source is
          always labeled.
        </p>
      </div>
      <ForexCalendarClient
        initialEvents={JSON.parse(JSON.stringify(initial))}
        initialSync={JSON.parse(JSON.stringify(sync))}
        initialSettings={JSON.parse(JSON.stringify(settings))}
        categories={categories}
      />
    </div>
  );
}
