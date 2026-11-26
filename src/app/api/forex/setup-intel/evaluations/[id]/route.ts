/**
 * Phase 9 — Snapshot detail API (GET /api/forex/setup-intel/evaluations/[id], §12).
 * Ownership-enforced; returns the frozen, reproducible snapshot.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { userId } = await requireUser();
  const { id } = await ctx.params;
  const row = await db.setupEvaluation.findFirst({ where: { id, userId } });
  if (!row) {
    return NextResponse.json(
      { ok: false, message: "Evaluation not found (or not yours)." },
      { status: 404 },
    );
  }
  return NextResponse.json({
    ok: true,
    evaluation: {
      ...row,
      overallScore: row.overallScore.toString(),
      evaluatedAt: row.evaluatedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    },
  });
}
