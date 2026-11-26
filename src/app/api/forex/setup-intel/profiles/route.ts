/**
 * Phase 9 — Profiles API (GET /api/forex/setup-intel/profiles, §12).
 * Read-only listing (templates + the user's stored profiles). Mutations go
 * through the ownership-checked server actions.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { db } from "@/lib/db";
import { DEFAULT_PROFILES } from "@/lib/setup-intel/profiles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const { userId } = await requireUser();
  const rows = await db.setupEvalProfile.findMany({
    where: { userId, isArchived: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      strategyType: true,
      weights: true,
      config: true,
      updatedAt: true,
    },
  });
  return NextResponse.json({
    ok: true,
    profiles: [
      ...DEFAULT_PROFILES.map((p) => ({ ...p, id: null, isTemplate: true })),
      ...rows.map((r) => ({ ...r, isTemplate: false })),
    ],
  });
}
