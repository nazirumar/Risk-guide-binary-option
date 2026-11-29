import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/server/lib/require-user";
import { listScannerCandidates } from "@/server/lib/scanner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ ok: false, message: "Unauthorized." }, { status: 401 });
  }
  const rl = await rateLimit(`scanner:api:candidates:${session.user.id}`, 60, 600);
  if (!rl.success) {
    return NextResponse.json({ ok: false, message: "Rate limit exceeded." }, { status: 429 });
  }

  const url = new URL(request.url);
  const watchlistId = url.searchParams.get("watchlistId");
  const symbol = url.searchParams.get("symbol");
  const status = url.searchParams.get("status");
  const raw = url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? "100";
  const limitRaw = Number(raw);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(limitRaw, 200)) : 100;
  const pageRaw = Number(url.searchParams.get("page") ?? "1");
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;

  try {
    const { userId } = await requireUser();
    const candidates = await listScannerCandidates({
      userId,
      watchlistId,
      symbol,
      status,
      limit,
      offset: (page - 1) * limit,
    });
    return NextResponse.json({
      ok: true,
      candidates,
      page,
      pageSize: limit,
      limit,
      hasMore: candidates.length === limit,
    });
  } catch {
    return NextResponse.json({ ok: false, message: "Unauthorized." }, { status: 401 });
  }
}
