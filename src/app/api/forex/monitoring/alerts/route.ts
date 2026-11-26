/**
 * Phase 10 — Alert list API (GET /api/forex/monitoring/alerts, §11).
 * Same filters as the history UI; ownership-scoped.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { getAlertHistoryAction } from "@/server/actions/monitoring";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const filters = {
    search: url.searchParams.get("search") ?? undefined,
    severity: (url.searchParams.get("severity") ?? undefined) as never,
    category: url.searchParams.get("category") ?? undefined,
    accountId: url.searchParams.get("accountId") ?? undefined,
    symbol: url.searchParams.get("symbol") ?? undefined,
    acknowledged: (url.searchParams.get("acknowledged") ?? undefined) as never,
    resolved: (url.searchParams.get("resolved") ?? undefined) as never,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    page: Number(url.searchParams.get("page") ?? "1") || 1,
    pageSize: Number(url.searchParams.get("pageSize") ?? "25") || 25,
  };
  const result = await getAlertHistoryAction(filters);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
