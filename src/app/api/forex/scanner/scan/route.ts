import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/server/lib/require-user";
import {
  enqueueScanJob,
  getOrCreateScannerConfig,
  normalizeScanRequest,
  runScannerEvaluation,
} from "@/server/lib/scanner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ ok: false, message: "Unauthorized." }, { status: 401 });
  }
  const rl = await rateLimit(`scanner:api:scan:${session.user.id}`, 20, 600);
  if (!rl.success) {
    return NextResponse.json({ ok: false, message: "Rate limit exceeded." }, { status: 429 });
  }

  let body: unknown = {};
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ ok: false, message: "Invalid JSON body." }, { status: 400 });
  }

  // Query parameters are accepted as a fallback so schedulers can trigger a
  // scan without constructing a JSON body. Explicit body fields win.
  const url = new URL(request.url);
  const fromQuery: Record<string, string> = {};
  for (const key of ["watchlistId", "symbol", "profile"] as const) {
    const value = url.searchParams.get(key);
    if (value) fromQuery[key] = value;
  }
  const requestInput = {
    ...fromQuery,
    ...(body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {}),
  };

  let parsed: ReturnType<typeof normalizeScanRequest>;
  try {
    parsed = normalizeScanRequest(requestInput);
  } catch (e) {
    if (e instanceof z.ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of e.issues) {
        const key = issue.path.join(".") || "form";
        if (!fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      return NextResponse.json(
        { ok: false, message: "Validation failed.", fieldErrors },
        { status: 400 },
      );
    }
    return NextResponse.json({ ok: false, message: "Invalid request." }, { status: 400 });
  }

  try {
    const { userId } = await requireUser();
    if (parsed.watchlistId) {
      const owned = await db.scannerWatchlist.findFirst({
        where: { id: parsed.watchlistId, userId },
        select: { id: true },
      });
      if (!owned) {
        return NextResponse.json({ ok: false, message: "Watchlist not found." }, { status: 404 });
      }
    }

    const config = await getOrCreateScannerConfig(userId);
    const job = await enqueueScanJob({
      userId,
      kind: parsed.symbol ? "INSTRUMENT" : parsed.watchlistId ? "WATCHLIST" : "MANUAL",
      watchlistId: parsed.watchlistId,
      symbol: parsed.symbol,
      profile: parsed.profile,
      payload: { ...parsed, requestedBy: "api" },
    });

    let processed = 0;
    let errors: string[] = [];
    if (config.enabled) {
      const res = await runScannerEvaluation({
        userId,
        watchlistId: parsed.watchlistId,
        symbol: parsed.symbol,
        profile: parsed.profile,
      });
      processed = res.evaluated;
      errors = res.errors;
      await db.scannerJob
        .update({
          where: { id: job.id },
          data: {
            status: res.ok ? "SUCCEEDED" : "FAILED",
            startedAt: new Date(),
            finishedAt: new Date(),
            lastError: errors.length > 0 ? errors.slice(0, 5).join("; ").slice(0, 500) : null,
            attempts: { increment: 1 },
          },
        })
        .catch(() => undefined);
    }

    return NextResponse.json({
      ok: true,
      jobId: job.id,
      deduped: job.status === "QUEUED" || job.status === "RUNNING",
      processed,
      enabled: config.enabled,
      errors: errors.slice(0, 10),
    });
  } catch {
    return NextResponse.json(
      { ok: false, message: "Unable to process scan request." },
      { status: 500 },
    );
  }
}
