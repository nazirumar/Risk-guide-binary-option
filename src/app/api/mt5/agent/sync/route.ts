/**
 * Phase 6 — Agent sync ingest endpoint (§11/§17/§18).
 *
 * POST /api/mt5/agent/sync — bearer token; body is the normalized snapshot
 * (account/positions/orders/deals/specs/quotes/candles). Server-side
 * normalization re-validates EVERYTHING (the agent's normalization is not
 * trusted). Rate limited per connection; overlapping runs for the same
 * connection are rejected with 409; results are idempotent.
 */
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyConnectionToken, ingestAgentSync, Mt5SyncBusyError } from "@/server/lib/mt5/ingest";
import { Mt5ConnectorError } from "@/server/lib/mt5/connector";

const MAX_BODY_BYTES = 12 * 1024 * 1024; // 12 MB push cap

// ─── per-connection sliding-window rate limiter (§18) ───────────────────────
const RATE_LIMIT_MAX = 60; // pushes per window
const RATE_LIMIT_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, number[]>();

function rateLimitAllow(key: string): boolean {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const arr = (rateBuckets.get(key) ?? []).filter((t) => t > windowStart);
  if (arr.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(key, arr);
    return false;
  }
  arr.push(now);
  rateBuckets.set(key, arr);
  return true;
}

export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return NextResponse.json({ error: "Missing bearer token." }, { status: 401 });

  const connection = await verifyConnectionToken(token);
  if (!connection) {
    await db.mt5AuditLog.create({ data: { action: "SYNC", outcome: "DENIED" } });
    return NextResponse.json({ error: "Invalid or revoked token." }, { status: 401 });
  }

  if (!rateLimitAllow(connection.tokenHash)) {
    await db.mt5AuditLog.create({
      data: {
        userId: connection.userId,
        connectionId: connection.id,
        action: "SYNC",
        outcome: "RATE_LIMITED",
      },
    });
    return NextResponse.json(
      { error: "Rate limit exceeded — slow down pushes.", code: "RATE_LIMITED" },
      { status: 429 },
    );
  }

  const rawLen = Number(req.headers.get("content-length") ?? 0);
  if (rawLen > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Payload too large.", code: "PAYLOAD_TOO_LARGE" },
      { status: 413 },
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "VALIDATION_ERROR" },
      { status: 400 },
    );
  }

  const kind =
    (body as { sync_kind?: string }).sync_kind === "INITIAL"
      ? "INITIAL"
      : (body as { sync_kind?: string }).sync_kind === "MANUAL"
        ? "MANUAL"
        : "INCREMENTAL";

  try {
    const result = await ingestAgentSync(connection.id, body, kind);
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof Mt5SyncBusyError) {
      return NextResponse.json({ error: e.message, code: "SYNC_BUSY" }, { status: 409 });
    }
    if (e instanceof Mt5ConnectorError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: 502 });
    }
    return NextResponse.json(
      { error: (e as Error).message.slice(0, 300), code: "SYNC_FAILED" },
      { status: 500 },
    );
  }
}
