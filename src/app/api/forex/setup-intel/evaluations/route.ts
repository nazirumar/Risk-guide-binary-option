/**
 * Phase 9 — Evaluation history API (GET /api/forex/setup-intel/evaluations, §12).
 * Ownership-scoped, paginated, planId-filterable. Snapshots are append-only;
 * this endpoint never recomputes scores.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const { userId } = await requireUser();
  const url = new URL(request.url);
  const planId = url.searchParams.get("planId");
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    50,
    Math.max(1, Number(url.searchParams.get("pageSize") ?? "20") || 20),
  );
  const symbol = url.searchParams.get("symbol");

  const where = {
    userId,
    ...(planId ? { planId } : {}),
    ...(symbol ? { symbol: symbol.toUpperCase() } : {}),
  };
  const [rows, total] = await Promise.all([
    db.setupEvaluation.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        planId: true,
        symbol: true,
        direction: true,
        classification: true,
        outcome: true,
        overallScore: true,
        engineVersion: true,
        evaluatedAt: true,
        profileSnapshot: true,
      },
    }),
    db.setupEvaluation.count({ where }),
  ]);
  return NextResponse.json({
    ok: true,
    total,
    page,
    pageSize,
    evaluations: rows.map((r) => ({
      ...r,
      overallScore: r.overallScore.toString(),
      profileName: (r.profileSnapshot as { name?: string } | null)?.name ?? null,
      evaluatedAt: r.evaluatedAt.toISOString(),
    })),
  });
}
