/**
 * Phase 3 — Forex calculators API (POST /api/forex/calculate).
 *
 * Auth: requireUser() (session cookie) — anonymous callers get redirected.
 * Ownership: a tradingAccountId in the body is verified against the session
 * user (resolveCalculatorContext → db.tradingAccount.findFirst({id, userId})).
 * Validation: Zod at the boundary (forexCalculatorRequestSchema) — a bad
 * payload never reaches the calculation engines.
 *
 * The route is a thin adapter: parsing in, JSON out; all math lives in the
 * pure engines and the service layer.
 */
import { NextResponse } from "next/server";
import { requireUser } from "@/server/lib/require-user";
import { forexCalculatorRequestSchema, runForexCalculator } from "@/server/lib/forex-calculators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const { userId } = await requireUser();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        calculator: null,
        errors: [{ code: "INVALID_JSON", message: "Request body must be valid JSON." }],
      },
      { status: 400 },
    );
  }

  const parsed = forexCalculatorRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        calculator: null,
        errors: parsed.error.issues.map((i) => ({
          code: `SCHEMA_${i.path.join(".") || "root"}`,
          message: i.message,
        })),
      },
      { status: 400 },
    );
  }

  const result = await runForexCalculator(userId, parsed.data);
  if (!result.ok) {
    // Ownership failures are 403; engine/domain rejections are 200 with
    // ok:false + structured errors (the caller asked a question, the answer
    // is "no, and here is why" — not an HTTP failure).
    const ownership = result.errors.some(
      (e) => e.code === "ACCOUNT_NOT_FOUND" || e.code === "UNKNOWN_SYMBOL",
    );
    return NextResponse.json(result, { status: ownership ? 403 : 200 });
  }
  return NextResponse.json(result, { status: 200 });
}
