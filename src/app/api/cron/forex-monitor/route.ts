/**
 * Phase 10 — Monitoring cron entry (POST /api/cron/forex-monitor, §12).
 * CRON_SECRET-gated like the Phase 8 briefing sweep. Runs cycles for all
 * enabled users, then the retention sweep. Every run is audited on AgentRun
 * kind="FOREX_MONITOR" (the job-status record — never assume a queued job ran).
 */
import { NextResponse } from "next/server";
import { runAllMonitoringCycles, pruneMonitoringHistory } from "@/server/lib/monitoring/cycle";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const provided =
    request.headers.get("x-cron-secret") ?? new URL(request.url).searchParams.get("secret");
  if (!secret || provided !== secret) {
    return NextResponse.json({ ok: false, message: "Unauthorized cron request." }, { status: 401 });
  }
  const now = new Date();
  const { runId, outcomes } = await runAllMonitoringCycles(now);
  const pruned = await pruneMonitoringHistory(now);
  return NextResponse.json({
    ok: true,
    runId,
    usersProcessed: outcomes.length,
    alertsCreated: outcomes.reduce((s, o) => s + o.alertsCreated, 0),
    alertsEscalated: outcomes.reduce((s, o) => s + o.alertsEscalated, 0),
    alertsResolved: outcomes.reduce((s, o) => s + o.alertsResolved, 0),
    failures: outcomes.filter((o) => !o.ok).map((o) => ({ userId: o.userId, error: o.error })),
    pruned,
  });
}

export async function GET() {
  return NextResponse.json(
    { ok: false, message: "POST only (CRON_SECRET-gated)." },
    { status: 405 },
  );
}
