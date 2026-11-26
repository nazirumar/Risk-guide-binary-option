/**
 * Phase 10 — Monitoring overview API (GET /api/forex/monitoring/overview, §8/§9).
 * The dashboard polls this endpoint (documented polling fallback — no
 * WebSocket server exists in this deployment). Ownership-scoped; every
 * response carries explicit freshness flags so stale data is NEVER shown
 * as live (§8E/§12).
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { getMonitoringOverviewAction } from "@/server/actions/monitoring";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const result = await getMonitoringOverviewAction();
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
