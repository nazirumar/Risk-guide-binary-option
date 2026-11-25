/**
 * Phase 7 — Planner quote API (GET /api/forex/planner/quote?symbol=EURUSD).
 *
 * Returns the freshest MT5 quote for a symbol with its freshness verdict so
 * the workspace can show LIVE / CACHED / STALE / MANUAL indicators (spec §10).
 * Stale data is returned but flagged — never presented as live. No new
 * market-data provider is introduced: the MT5 sync tables are the only source.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { getQuoteForSymbol } from "@/server/lib/forex-planner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const { userId } = await requireUser();
  const url = new URL(request.url);
  const symbol = (url.searchParams.get("symbol") ?? "").trim();
  if (!symbol || symbol.length > 30) {
    return NextResponse.json(
      { ok: false, message: "A symbol query parameter is required." },
      { status: 400 },
    );
  }
  const quote = await getQuoteForSymbol(userId, symbol);
  return NextResponse.json({ ok: true, quote });
}
