"use server";

/**
 * Phase 6 — MT5 connection-center actions (§15): create/rotate/revoke/
 * delete connections, request manual sync, map imported MT5 accounts to
 * RiskGuard FOREX accounts. Ownership is enforced on every operation and
 * the connection token is shown EXACTLY ONCE (only its SHA-256 is stored).
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import {
  generateConnectionToken,
  rotateConnectionToken,
  revokeConnectionToken,
} from "@/server/lib/mt5/ingest";

export interface Mt5ActionOk {
  ok: true;
  message: string;
  token?: string;
  id?: string;
}
export interface Mt5ActionFail {
  ok: false;
  message: string;
}

/** Create a connection: returns the raw token once. */
export async function createMt5ConnectionAction(
  name: string,
): Promise<Mt5ActionOk | Mt5ActionFail> {
  const { userId } = await requireUser();
  const parsed = z.string().min(1).max(120).safeParse(name.trim());
  if (!parsed.success) return { ok: false, message: "Connection name must be 1-120 characters." };
  const count = await db.mt5Connection.count({ where: { userId, status: { not: "REVOKED" } } });
  if (count >= 10)
    return { ok: false, message: "Connection limit reached (10 active connections)." };
  const { token, hash, prefix } = generateConnectionToken();
  const connection = await db.mt5Connection.create({
    data: { userId, name: parsed.data, tokenHash: hash, tokenPrefix: prefix, status: "PENDING" },
  });
  await db.mt5AuditLog.create({
    data: { userId, connectionId: connection.id, action: "CONNECTION_CREATE", outcome: "OK" },
  });
  return {
    ok: true,
    message: "Connection created — copy the token now, it is shown ONLY once.",
    token,
    id: connection.id,
  };
}

export async function rotateMt5TokenAction(
  connectionId: string,
): Promise<Mt5ActionOk | Mt5ActionFail> {
  const { userId } = await requireUser();
  const result = await rotateConnectionToken(userId, connectionId);
  if (!result) return { ok: false, message: "Connection not found." };
  return {
    ok: true,
    message: "Token rotated — the new token is shown ONLY once (the old one no longer works).",
    token: result.token,
  };
}

export async function revokeMt5ConnectionAction(
  connectionId: string,
): Promise<Mt5ActionOk | Mt5ActionFail> {
  const { userId } = await requireUser();
  const ok = await revokeConnectionToken(userId, connectionId);
  if (!ok) return { ok: false, message: "Connection not found." };
  return { ok: true, message: "Connection revoked — the agent can no longer authenticate." };
}

export async function deleteMt5ConnectionAction(
  connectionId: string,
): Promise<Mt5ActionOk | Mt5ActionFail> {
  const { userId } = await requireUser();
  // Cascades delete imported positions/deals/specs — user journal trades are
  // Trade rows and are NEVER touched (§13).
  const deleted = await db.mt5Connection.deleteMany({ where: { id: connectionId, userId } });
  if (deleted.count === 0) return { ok: false, message: "Connection not found." };
  await db.mt5AuditLog.create({ data: { userId, action: "CONNECTION_DELETE", outcome: "OK" } });
  return {
    ok: true,
    message: "Connection and its imported broker data deleted (journal trades unaffected).",
  };
}

export async function requestMt5SyncNowAction(
  connectionId: string,
): Promise<Mt5ActionOk | Mt5ActionFail> {
  const { userId } = await requireUser();
  const updated = await db.mt5Connection.updateMany({
    where: { id: connectionId, userId, status: { not: "REVOKED" } },
    data: { syncNowRequested: true },
  });
  if (updated.count === 0) return { ok: false, message: "Connection not found or revoked." };
  return {
    ok: true,
    message: "Sync requested — the agent will push on its next poll (typically within a minute).",
  };
}

const mapSchema = z.object({
  mt5AccountId: z.string().min(1),
  riskGuardAccountId: z.string().nullable(),
});

/** Map an imported MT5 account to a RiskGuard FOREX account (user-controlled). */
export async function mapMt5AccountAction(input: unknown): Promise<Mt5ActionOk | Mt5ActionFail> {
  const { userId } = await requireUser();
  const parsed = mapSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid mapping request." };
  const { mt5AccountId, riskGuardAccountId } = parsed.data;

  const mt5Account = await db.mt5Account.findFirst({ where: { id: mt5AccountId, userId } });
  if (!mt5Account) return { ok: false, message: "MT5 account not found." };

  if (riskGuardAccountId) {
    const target = await db.tradingAccount.findFirst({
      where: { id: riskGuardAccountId, userId, market: "FOREX", isArchived: false },
      select: { id: true, currency: true },
    });
    if (!target)
      return {
        ok: false,
        message: "RiskGuard account not found (must be a FOREX-market account you own).",
      };
    // Currency must match to avoid silently mixing amounts (§14 principle).
    if (target.currency.toUpperCase() !== mt5Account.currency.toUpperCase()) {
      return {
        ok: false,
        message: `Currency mismatch: MT5 account is ${mt5Account.currency}, RiskGuard account is ${target.currency}.`,
      };
    }
    await db.mt5Account.update({
      where: { id: mt5Account.id },
      data: { riskGuardAccountId: target.id, isMapped: true },
    });
    return { ok: true, message: "MT5 account mapped to the RiskGuard account." };
  }

  await db.mt5Account.update({
    where: { id: mt5Account.id },
    data: { riskGuardAccountId: null, isMapped: false },
  });
  return { ok: true, message: "Mapping removed." };
}
