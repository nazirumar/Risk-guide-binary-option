/**
 * Phase 8 — Calendar synchronization cron (GET /api/cron/calendar-sync, §10/§11).
 *
 * CRON_SECRET-gated (same convention as the other cron routes). Recommended
 * schedule: every 15 minutes. Responsibilities:
 *   1. Scheduled synchronization — only when a calendar provider is actually
 *      configured (CALENDAR_PROVIDER). With none configured this is an honest
 *      no-op for sync (CSV/manual calendar), never a fake success.
 *   2. Approaching-event notifications for opted-in users (§11), honoring
 *      impact thresholds, currency filters, quiet hours — deduplicated per
 *      (user, event) via an existing-notification check. No delivery claims
 *      beyond what the in-app channel actually writes.
 */
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  listUsersForApproachingNotifications,
  getGlobalCalendarStatus,
} from "@/server/lib/calendar/service";
import { parseNewsRiskConfig } from "@/lib/calendar";
import { createNotificationIfAllowed } from "@/server/actions/notifications";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: Request) {
  const authHeader = req.headers.get("authorization");
  const token = new URL(req.url).searchParams.get("token");
  const expected = process.env.CRON_SECRET;
  if (expected) {
    const provided = authHeader === `Bearer ${expected}` || token === expected;
    if (!provided) {
      return new NextResponse(JSON.stringify({ error: "Unauthorized." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  const now = new Date();
  const sync: Record<string, unknown> = { providerConfigured: false, ok: null, message: null };
  const providerName = process.env.CALENDAR_PROVIDER?.trim();

  // 1. Scheduled sync — only with a configured provider (§10: no unnecessary
  // provider requests; with none, the CSV/manual calendar simply persists).
  if (providerName) {
    sync.providerConfigured = true;
    sync.message = `Provider "${providerName}" is not implemented in this build — implement resolveCalendarProvider() per docs/intelligence/ECONOMIC_CALENDAR_PROVIDER_SETUP.md.`;
    // The mock provider must never run in production cron (§3 honesty rules).
  }

  // 2. Approaching-event notifications (§11) — deduped per (user, event).
  let notified = 0;
  try {
    const targets = await listUsersForApproachingNotifications(now);
    for (const target of targets) {
      const settings = await db.newsRiskSettings.findUnique({ where: { userId: target.userId } });
      if (!settings) continue;
      const config = parseNewsRiskConfig(settings.config);
      if (inQuietHours(config.notifications.quietHours, now)) continue;
      const events = await db.economicEvent.findMany({
        where: { id: { in: target.eventIds } },
        select: { id: true, eventName: true, currency: true, impact: true, scheduledAt: true },
      });
      for (const event of events) {
        const minutesUntil = Math.round((event.scheduledAt.getTime() - now.getTime()) / 60_000);
        const dedupeKey = `calendar-approaching:${event.id}`;
        const existing = await db.notification.findFirst({
          where: {
            userId: target.userId,
            type: "NEWS_EVENT_APPROACHING",
            body: { contains: dedupeKey },
            createdAt: { gte: new Date(now.getTime() - 6 * 3_600_000) },
          },
          select: { id: true },
        });
        if (existing) continue;
        await createNotificationIfAllowed(
          target.userId,
          "NEWS_EVENT_APPROACHING",
          "Economic event approaching",
          `${event.impact} impact: ${event.eventName} (${event.currency}) releases in ${minutesUntil} min. [${dedupeKey}]`,
        );
        notified++;
      }
    }
  } catch (e) {
    await db.calendarSyncState.upsert({
      where: { provider: "NOTIFICATIONS" },
      create: {
        provider: "NOTIFICATIONS",
        lastAttemptAt: now,
        lastErrorAt: now,
        lastError: (e as Error).message,
      },
      update: { lastAttemptAt: now, lastErrorAt: now, lastError: (e as Error).message },
    });
  }

  const calendarStatus = await getGlobalCalendarStatus();
  return NextResponse.json({
    ok: true,
    ranAt: now.toISOString(),
    sync,
    notifications: { notified },
    calendarStatus,
  });
}

function inQuietHours(qh: { start: string; end: string } | null, now: Date): boolean {
  if (!qh) return false;
  const hhmm = (d: Date) =>
    `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const cur = hhmm(now);
  if (qh.start <= qh.end) return cur >= qh.start && cur <= qh.end;
  return cur >= qh.start || cur <= qh.end; // overnight window
}
