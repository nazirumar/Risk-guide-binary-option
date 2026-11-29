import { NextResponse } from "next/server";
import { processScannerQueue } from "@/server/lib/scanner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * CRON-only scanner worker. Auth matches the existing cron routes:
 * `Authorization: Bearer $CRON_SECRET`, `x-cron-secret`, `?secret=` or `?token=`.
 */
function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const authHeader = request.headers.get("authorization");
  const url = new URL(request.url);
  const provided =
    authHeader === `Bearer ${secret}` ||
    request.headers.get("x-cron-secret") === secret ||
    url.searchParams.get("secret") === secret ||
    url.searchParams.get("token") === secret;
  return provided;
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, message: "Unauthorized cron request." }, { status: 401 });
  }

  const limitRaw = Number(new URL(request.url).searchParams.get("limit") ?? "5");
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(limitRaw, 20)) : 5;
  const result = await processScannerQueue({ limit });
  return NextResponse.json({ ok: true, ...result });
}

export async function GET() {
  return NextResponse.json(
    { ok: false, message: "POST only (CRON_SECRET-gated)." },
    { status: 405 },
  );
}
