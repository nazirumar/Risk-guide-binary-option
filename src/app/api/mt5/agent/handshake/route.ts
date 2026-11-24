/**
 * Phase 6 — Agent handshake endpoint (§4/§18).
 *
 * POST /api/mt5/agent/handshake — bearer token (connection token) →
 * returns server time, connection identity and push configuration. Marks
 * the connection CONNECTED and records the terminal snapshot. Read-only on
 * the broker; authentication is per-connection; failures are audited.
 */
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyConnectionToken } from "@/server/lib/mt5/ingest";

const MAX_BODY_BYTES = 64 * 1024;

export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    return NextResponse.json({ error: "Missing bearer token." }, { status: 401 });
  }
  const connection = await verifyConnectionToken(token);
  if (!connection) {
    await db.mt5AuditLog.create({ data: { action: "HANDSHAKE", outcome: "DENIED" } });
    return NextResponse.json({ error: "Invalid or revoked token." }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES)
      return NextResponse.json({ error: "Payload too large." }, { status: 413 });
    body = text ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const agentVersion =
    typeof body.agent_version === "string" ? body.agent_version.slice(0, 40) : null;
  const terminal = (body.terminal ?? null) as never;

  await db.mt5Connection.update({
    where: { id: connection.id },
    data: {
      status: "CONNECTED",
      lastHandshakeAt: new Date(),
      agentVersion,
      terminalInfo: terminal,
    },
  });
  await db.mt5AuditLog.create({
    data: {
      userId: connection.userId,
      connectionId: connection.id,
      action: "HANDSHAKE",
      outcome: "OK",
      ip: req.headers.get("x-forwarded-for"),
      agentVersion,
    },
  });

  return NextResponse.json({
    ok: true,
    connectionId: connection.id,
    serverTime: new Date().toISOString(),
    syncNowRequested: connection.syncNowRequested,
    config: {
      // Sensible defaults (§11): the agent polls; pushes are idempotent.
      syncIntervalSec: 60,
      dealsIncremental: true,
      maxCandlesPerPush: 5000,
    },
  });
}
