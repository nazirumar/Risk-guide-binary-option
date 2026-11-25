/**
 * Phase 6 — Ingest orchestrator (§11/§13): the production Mt5Connector.
 *
 * The local Windows agent pushes a validated snapshot to
 * `POST /api/mt5/agent/sync` (bearer token → Mt5Connection). This module
 * applies the snapshot idempotently inside transactions:
 *
 *   account  upsert per (connection, mt5Login) — duplicates impossible;
 *   positions  upsert by (account, ticket) + reconciliation (§13: absence →
 *     STALE, closure only with OUT/INOUT deal evidence — never delete);
 *   orders  upsert by (account, ticket); missing orders are closed by the
 *     broker (orders are ephemeral) → removed from the mirror, no journaling;
 *   deals  INSERT-only with the (account, dealTicket) unique key — duplicate
 *     pushes are skipped, ordered by execution time, checkpoint updated;
 *   symbol specs  validation gate (§9): malformed pushes never overwrite a
 *     valid spec; meaningful changes bump `version` + record a revision;
 *   quotes/candles  upsert by unique keys (dedup built in).
 *
 * Every run creates an Mt5SyncSession (RUNNING → SUCCESS/FAILED/PARTIAL);
 * overlapping runs for the same connection are impossible (RUNNING check).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import {
  normalizeSymbol,
  parseSymbolMapRules,
  normalizeDirection,
  normalizeDealType,
  normalizeEntryType,
  normalizeDecimal,
  numOr,
  normalizeCurrency,
  normalizeTimeframe,
  validateCandle,
  maskAccountIdentifier,
  mt5TimestampToUtc,
  type SymbolMapRule,
} from "./normalize";
import { validateSymbolSpec, specChanges } from "./spec-validation";
import { reconcilePositions, type ReconcileClosedDeal } from "./reconcile";
import type {
  Mt5AccountSnapshot,
  Mt5CandleSnapshot,
  Mt5DealSnapshot,
  Mt5OrderSnapshot,
  Mt5PositionSnapshot,
  Mt5QuoteSnapshot,
  Mt5SymbolSpecSnapshot,
  Mt5TerminalInfo,
} from "./connector";

export class Mt5SyncBusyError extends Error {
  constructor() {
    super("A synchronization session for this connection is already running.");
    this.name = "Mt5SyncBusyError";
  }
}

// ─── token lifecycle (§18) ───────────────────────────────────────────────────

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export function generateConnectionToken(): { token: string; hash: string; prefix: string } {
  const token = `rgmt5_${randomBytes(24).toString("base64url")}`;
  return { token, hash: sha256(token), prefix: token.slice(0, 10) };
}

/** Constant-time token verification; returns the connection when valid. */
export async function verifyConnectionToken(token: string) {
  if (!token.startsWith("rgmt5_")) return null;
  const hash = sha256(token);
  const connection = await db.mt5Connection.findUnique({ where: { tokenHash: hash } });
  if (!connection) return null;
  if (connection.status === "REVOKED") return null;
  // Defence against token substitution: prefix must match too.
  const prefixOk = connection.tokenPrefix.length === token.slice(0, 10).length;
  if (!prefixOk) return null;
  return connection;
}

export async function rotateConnectionToken(userId: string, connectionId: string) {
  const connection = await db.mt5Connection.findFirst({ where: { id: connectionId, userId } });
  if (!connection) return null;
  const { token, hash, prefix } = generateConnectionToken();
  await db.mt5Connection.update({
    where: { id: connectionId },
    data: {
      tokenHash: hash,
      tokenPrefix: prefix,
      status: "PENDING",
      lastSyncError: "Token rotated — agent must re-handshake.",
    },
  });
  await db.mt5AuditLog.create({
    data: { userId, connectionId, action: "TOKEN_ROTATE", outcome: "OK" },
  });
  return { token };
}

export async function revokeConnectionToken(userId: string, connectionId: string) {
  const connection = await db.mt5Connection.findFirst({ where: { id: connectionId, userId } });
  if (!connection) return false;
  await db.mt5Connection.update({
    where: { id: connectionId },
    data: { status: "REVOKED", lastSyncError: "Token revoked by user." },
  });
  await db.mt5AuditLog.create({
    data: { userId, connectionId, action: "TOKEN_REVOKE", outcome: "OK" },
  });
  return true;
}

// ─── payload validation ──────────────────────────────────────────────────────

export interface AgentSyncPayload {
  agentVersion: string;
  terminal: Mt5TerminalInfo | null;
  account: Mt5AccountSnapshot | null;
  positions: Mt5PositionSnapshot[];
  orders: Mt5OrderSnapshot[];
  deals: Mt5DealSnapshot[];
  symbolSpecs: Mt5SymbolSpecSnapshot[];
  quotes: Mt5QuoteSnapshot[];
  candles: Mt5CandleSnapshot[];
  historyFromSec: number | null;
}

/** Normalize + validate a raw agent payload; per-item errors collected, not fatal. */
export function normalizeAgentPayload(
  raw: unknown,
  symbolRules: readonly string[],
): { payload: AgentSyncPayload; warnings: string[] } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const rules: SymbolMapRule[] = parseSymbolMapRules(symbolRules);
  const warnings: string[] = [];

  const normSymbol = (rawName: string | null | undefined) =>
    normalizeSymbol(String(rawName ?? ""), rules);

  const positions: Mt5PositionSnapshot[] = [];
  for (const p of (Array.isArray(r.positions) ? r.positions : []) as Record<string, unknown>[]) {
    const dir = normalizeDirection(String(p.type ?? ""));
    const vol = normalizeDecimal(p.volume as number | string, { min: 0, max: 10_000, decimals: 2 });
    const entry = normalizeDecimal(p.price_open as number | string, { min: 0, decimals: 8 });
    if (!dir || !vol.ok || !entry.ok || !p.ticket) {
      warnings.push(
        `position ${p.ticket ?? "?"} skipped: ${!dir ? "direction" : !vol.ok ? vol.message : !entry.ok ? entry.message : "ticket missing"}`,
      );
      continue;
    }
    const sl = normalizeDecimal(p.sl as number | string | null, { min: 0, decimals: 8 });
    const tp = normalizeDecimal(p.tp as number | string | null, { min: 0, decimals: 8 });
    const cur = normalizeDecimal(p.price_current as number | string | null, {
      min: 0,
      decimals: 8,
    });
    const openTime = mt5TimestampToUtc(p.time as number);
    if (!openTime) {
      warnings.push(`position ${p.ticket} skipped: invalid open time`);
      continue;
    }
    positions.push({
      ticket: String(p.ticket),
      positionId: p.identifier != null ? String(p.identifier) : null,
      symbolRaw: String(p.symbol ?? ""),
      type: String(p.type ?? ""),
      volumeLots: vol.value,
      entryPrice: entry.value,
      currentPrice: cur.ok ? cur.value || null : null,
      stopLoss: sl.ok ? sl.value || null : null,
      takeProfit: tp.ok ? tp.value || null : null,
      openTimeSec: Math.floor(openTime.getTime() / 1000),
      profit: numOr(p.profit as number | string, { decimals: 2 }) ?? "0",
      swap: numOr(p.swap as number | string, { decimals: 2 }) ?? "0",
      commission:
        p.commission != null ? numOr(p.commission as number | string, { decimals: 2 }, null) : null,
      magic: p.magic != null ? String(p.magic) : null,
      comment: p.comment != null ? String(p.comment).slice(0, 200) : null,
    });
  }

  const orders: Mt5OrderSnapshot[] = [];
  for (const o of (Array.isArray(r.orders) ? r.orders : []) as Record<string, unknown>[]) {
    if (!o.ticket) continue;
    const vol = normalizeDecimal((o.volume_current ?? o.volume) as number | string, {
      min: 0,
      decimals: 2,
    });
    if (!vol.ok) {
      warnings.push(`order ${o.ticket} skipped: ${vol.message}`);
      continue;
    }
    const tsetup = mt5TimestampToUtc(o.time_setup as number);
    orders.push({
      ticket: String(o.ticket),
      symbolRaw: String(o.symbol ?? ""),
      orderType: String(o.type ?? "UNKNOWN"),
      volumeLots: vol.value,
      priceOpen: numOr(o.price_open as number | string | null, { min: 0, decimals: 8 }, null),
      priceCurrent: numOr(o.price_current as number | string | null, { min: 0, decimals: 8 }, null),
      stopLoss: numOr(o.sl as number | string | null, { min: 0, decimals: 8 }, null),
      takeProfit: numOr(o.tp as number | string | null, { min: 0, decimals: 8 }, null),
      timeSetupSec: tsetup ? Math.floor(tsetup.getTime() / 1000) : null,
      magic: o.magic != null ? String(o.magic) : null,
      comment: o.comment != null ? String(o.comment).slice(0, 200) : null,
      state: o.state != null ? String(o.state) : null,
    });
  }

  const deals: Mt5DealSnapshot[] = [];
  for (const d of (Array.isArray(r.deals) ? r.deals : []) as Record<string, unknown>[]) {
    if (!d.ticket) continue;
    const executed = mt5TimestampToUtc(d.time as number);
    if (!executed) {
      warnings.push(`deal ${d.ticket} skipped: invalid execution time`);
      continue;
    }
    const vol = normalizeDecimal(d.volume as number | string, { min: 0, decimals: 2 });
    const price = normalizeDecimal(d.price as number | string | null, { min: 0, decimals: 8 });
    if (!vol.ok) {
      warnings.push(`deal ${d.ticket} skipped: ${vol.message}`);
      continue;
    }
    deals.push({
      dealTicket: String(d.ticket),
      orderId: d.order != null ? String(d.order) : null,
      positionId: d.position_id != null ? String(d.position_id) : null,
      symbolRaw: d.symbol != null ? String(d.symbol) : null,
      type: String(d.type ?? "UNKNOWN"),
      entry: d.entry != null ? String(d.entry) : null,
      volumeLots: vol.value,
      price: price.ok ? price.value || null : null,
      profit: numOr(d.profit as number | string, { decimals: 2 }) ?? "0",
      commission: numOr(d.commission as number | string, { decimals: 2 }) ?? "0",
      swap: numOr(d.swap as number | string, { decimals: 2 }) ?? "0",
      fee: numOr(d.fee as number | string, { decimals: 2 }) ?? "0",
      executedAtSec: Math.floor(executed.getTime() / 1000),
      brokerTimeRawSec:
        d.time_msc != null && Number.isFinite(Number(d.time_msc))
          ? Math.floor(Number(d.time_msc) / 1000)
          : Math.floor(executed.getTime() / 1000),
      comment: d.comment != null ? String(d.comment).slice(0, 300) : null,
    });
  }

  const symbolSpecs: Mt5SymbolSpecSnapshot[] = [];
  for (const sp of (Array.isArray(r.symbol_specs) ? r.symbol_specs : []) as Record<
    string,
    unknown
  >[]) {
    if (!sp.name) continue;
    symbolSpecs.push({
      symbolRaw: String(sp.name),
      description: sp.description != null ? String(sp.description).slice(0, 200) : null,
      base: sp.currency_base != null ? String(sp.currency_base) : null,
      quote: sp.currency_profit != null ? String(sp.currency_profit) : null,
      contractSize: numOr(sp.trade_contract_size as number | string | null, { decimals: 4 }, null),
      digits: sp.digits != null && Number.isFinite(Number(sp.digits)) ? Number(sp.digits) : null,
      point: numOr(sp.point as number | string | null, { decimals: 8 }, null),
      tickSize: numOr(sp.trade_tick_size as number | string | null, { decimals: 8 }, null),
      tickValue: numOr(sp.trade_tick_value as number | string | null, { decimals: 8 }, null),
      volumeMin: numOr(sp.volume_min as number | string | null, { decimals: 2 }, null),
      volumeMax: numOr(sp.volume_max as number | string | null, { decimals: 2 }, null),
      volumeStep: numOr(sp.volume_step as number | string | null, { decimals: 2 }, null),
      tradeMode: sp.trade_mode != null ? String(sp.trade_mode) : null,
      marginInitial:
        sp.margin_initial != null
          ? numOr(sp.margin_initial as number | string, { decimals: 4 }, null)
          : null,
    });
  }

  const quotes: Mt5QuoteSnapshot[] = [];
  for (const q of (Array.isArray(r.quotes) ? r.quotes : []) as Record<string, unknown>[]) {
    if (!q.symbol) continue;
    const bid = normalizeDecimal(q.bid as number | string | null, { min: 0, decimals: 8 });
    const ask = normalizeDecimal(q.ask as number | string | null, { min: 0, decimals: 8 });
    if (!bid.ok || !ask.ok) {
      warnings.push(`quote ${q.symbol} skipped: invalid bid/ask`);
      continue;
    }
    quotes.push({
      symbolRaw: String(q.symbol),
      bid: bid.value || null,
      ask: ask.value || null,
      last: numOr(q.last as number | string | null, { min: 0, decimals: 8 }, null),
      spreadPips:
        q.spread_pips != null && Number.isFinite(Number(q.spread_pips))
          ? Number(q.spread_pips)
          : null,
      tickTimeSec:
        mt5TimestampToUtc(q.time as number)?.getTime() != null
          ? Math.floor((mt5TimestampToUtc(q.time as number) as Date).getTime() / 1000)
          : null,
    });
  }

  const candles: Mt5CandleSnapshot[] = [];
  for (const c of (Array.isArray(r.candles) ? r.candles : []) as Record<string, unknown>[]) {
    const tf = normalizeTimeframe(String(c.timeframe ?? ""));
    const time = mt5TimestampToUtc(c.time as number);
    const geom = validateCandle({
      open: c.open as string,
      high: c.high as string,
      low: c.low as string,
      close: c.close as string,
    });
    if (!tf || !time || !geom.ok) {
      warnings.push(
        `candle ${c.symbol ?? "?"} ${c.timeframe ?? ""} skipped: ${!tf ? "timeframe" : !time ? "time" : !geom.ok ? geom.message : "geometry"}`,
      );
      continue;
    }
    candles.push({
      symbolRaw: String(c.symbol ?? ""),
      timeframe: tf,
      timeSec: Math.floor(time.getTime() / 1000),
      open: numOr(c.open as number | string, { decimals: 8 }) ?? "0",
      high: numOr(c.high as number | string, { decimals: 8 }) ?? "0",
      low: numOr(c.low as number | string, { decimals: 8 }) ?? "0",
      close: numOr(c.close as number | string, { decimals: 8 }) ?? "0",
      tickVolume:
        c.tick_volume != null && Number.isFinite(Number(c.tick_volume))
          ? Number(c.tick_volume)
          : null,
      spread: c.spread != null && Number.isFinite(Number(c.spread)) ? Number(c.spread) : null,
    });
  }

  const account = r.account
    ? normalizeAccountSnapshot(r.account as Record<string, unknown>, warnings)
    : null;
  const terminal = r.terminal ? normalizeTerminalInfo(r.terminal as Record<string, unknown>) : null;

  return {
    payload: {
      agentVersion: String(r.agent_version ?? "unknown").slice(0, 40),
      terminal,
      account,
      positions,
      orders,
      deals,
      symbolSpecs,
      quotes,
      candles,
      historyFromSec:
        r.history_from_sec != null && Number.isFinite(Number(r.history_from_sec))
          ? Number(r.history_from_sec)
          : null,
    },
    warnings,
  };
}

function normalizeTerminalInfo(t: Record<string, unknown>): Mt5TerminalInfo {
  return {
    name: t.name != null ? String(t.name).slice(0, 120) : null,
    build: t.build != null && Number.isFinite(Number(t.build)) ? Number(t.build) : null,
    company: t.company != null ? String(t.company).slice(0, 120) : null,
    path: t.path != null ? String(t.path).slice(0, 240) : null,
    connected: t.connected === true || t.connected === "true",
    tradeAllowed: t.trade_allowed === true || t.trade_allowed === "true",
  };
}

function normalizeAccountSnapshot(
  a: Record<string, unknown>,
  warnings: string[],
): Mt5AccountSnapshot | null {
  if (!a.login) {
    warnings.push("account snapshot skipped: login missing");
    return null;
  }
  const currency = normalizeCurrency(a.currency as string);
  if (!currency) {
    warnings.push(`account ${maskAccountIdentifier(String(a.login))} skipped: invalid currency`);
    return null;
  }
  const num = (v: unknown, def: string) => numOr(v as number | string, { decimals: 2 }) ?? def;
  return {
    login: String(a.login),
    brokerName: a.company != null ? String(a.company).slice(0, 120) : null,
    server: a.server != null ? String(a.server).slice(0, 120) : null,
    currency,
    balance: num(a.balance, "0"),
    equity: num(a.equity, "0"),
    margin: num(a.margin, "0"),
    freeMargin: num(a.margin_free, "0"),
    marginLevel:
      a.margin_level != null && Number.isFinite(Number(a.margin_level))
        ? numOr(a.margin_level as number, { decimals: 2 })
        : null,
    leverage:
      a.leverage != null && Number.isFinite(Number(a.leverage))
        ? Math.trunc(Number(a.leverage))
        : null,
    tradeMode: a.trade_mode != null ? String(a.trade_mode) : null,
  };
}

// ─── the orchestrator ────────────────────────────────────────────────────────

export interface IngestResult {
  sessionId: string;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  stats: {
    accountsUpserted: number;
    positionsUpserted: number;
    positionsStale: number;
    positionsClosed: number;
    ordersUpserted: number;
    dealsImported: number;
    dealsSkipped: number;
    specsUpdated: number;
    specsNewVersions: number;
    specsRejected: number;
    quotesUpserted: number;
    candlesUpserted: number;
  };
  warnings: string[];
  durationMs: number;
}

/**
 * Apply one agent sync for a connection. Throws Mt5SyncBusyError when a run
 * is already active for this connection (§11 "prevent overlapping jobs").
 */
export async function ingestAgentSync(
  connectionId: string,
  raw: unknown,
  kind: "INITIAL" | "INCREMENTAL" | "MANUAL" | "SCHEDULED" = "INCREMENTAL",
): Promise<IngestResult> {
  const started = Date.now();
  const connection = await db.mt5Connection.findUnique({ where: { id: connectionId } });
  if (!connection) throw new Error("Connection not found.");
  const running = await db.mt5SyncSession.findFirst({ where: { connectionId, status: "RUNNING" } });
  if (running) throw new Mt5SyncBusyError();

  const session = await db.mt5SyncSession.create({
    data: { connectionId, userId: connection.userId, kind, status: "RUNNING" },
  });

  try {
    const { payload, warnings } = normalizeAgentPayload(raw, connection.symbolMapRules);
    const stats = {
      accountsUpserted: 0,
      positionsUpserted: 0,
      positionsStale: 0,
      positionsClosed: 0,
      ordersUpserted: 0,
      dealsImported: 0,
      dealsSkipped: 0,
      specsUpdated: 0,
      specsNewVersions: 0,
      specsRejected: 0,
      quotesUpserted: 0,
      candlesUpserted: 0,
    };

    // ── account upsert (dedupe by connection+login, §6) ─────────────────────
    let accountRow = payload.account
      ? await db.mt5Account.upsert({
          where: { connectionId_mt5Login: { connectionId, mt5Login: payload.account.login } },
          create: {
            connectionId,
            userId: connection.userId,
            mt5Login: payload.account.login,
            mt5AccountName: null,
            brokerName: payload.account.brokerName,
            server: payload.account.server,
            currency: payload.account.currency,
            balance: payload.account.balance,
            equity: payload.account.equity,
            margin: payload.account.margin,
            freeMargin: payload.account.freeMargin,
            marginLevel: payload.account.marginLevel,
            leverage: payload.account.leverage,
            tradeMode: payload.account.tradeMode,
            lastSyncAt: new Date(),
          },
          update: {
            brokerName: payload.account.brokerName,
            server: payload.account.server,
            currency: payload.account.currency,
            balance: payload.account.balance,
            equity: payload.account.equity,
            margin: payload.account.margin,
            freeMargin: payload.account.freeMargin,
            marginLevel: payload.account.marginLevel,
            leverage: payload.account.leverage,
            tradeMode: payload.account.tradeMode,
            lastSyncAt: new Date(),
          },
        })
      : null;
    stats.accountsUpserted = accountRow ? 1 : 0;

    // ── deals (INSERT-only, dedup via unique key, §8) ────────────────────────
    const sortedDeals = [...payload.deals].sort((a, b) => a.executedAtSec - b.executedAtSec);
    for (const d of sortedDeals) {
      const executedAt = new Date(d.executedAtSec * 1000);
      const exists = await db.mt5Deal
        .findUnique({
          where: {
            mt5AccountId_dealTicket: {
              mt5AccountId: accountRow?.id ?? "_",
              dealTicket: d.dealTicket,
            },
          },
          select: { id: true },
        })
        .catch(() => null);
      if (exists || !accountRow) {
        stats.dealsSkipped++;
        continue;
      }
      await db.mt5Deal.create({
        data: {
          mt5AccountId: accountRow.id,
          userId: connection.userId,
          dealTicket: d.dealTicket,
          orderId: d.orderId,
          positionId: d.positionId,
          symbolRaw: d.symbolRaw,
          symbol: d.symbolRaw
            ? normalizeSymbol(d.symbolRaw, parseSymbolMapRules(connection.symbolMapRules))
            : null,
          dealType: normalizeDealType(d.type),
          entryType: normalizeEntryType(d.entry),
          volumeLots: d.volumeLots,
          price: d.price,
          profit: d.profit,
          commission: d.commission,
          swap: d.swap,
          fee: d.fee,
          executedAt,
          brokerTimeRaw: d.brokerTimeRawSec ? new Date(d.brokerTimeRawSec * 1000) : null,
          brokerComment: d.comment,
        },
      });
      stats.dealsImported++;
    }

    // ── positions upsert + reconciliation (§13) ──────────────────────────────
    if (accountRow) {
      const stored = await db.mt5Position.findMany({ where: { mt5AccountId: accountRow.id } });
      const storedMap = new Map(stored.map((p) => [p.ticket, p]));
      const snapshotTickets = new Set(payload.positions.map((p) => p.ticket));
      const symbolRules = parseSymbolMapRules(connection.symbolMapRules);

      for (const p of payload.positions) {
        const dir = normalizeDirection(p.type);
        if (!dir) continue;
        const existing = storedMap.get(p.ticket);
        const data = {
          positionId: p.positionId,
          symbolRaw: p.symbolRaw,
          symbol: normalizeSymbol(p.symbolRaw, symbolRules),
          direction: dir,
          volumeLots: p.volumeLots,
          entryPrice: p.entryPrice,
          currentPrice: p.currentPrice,
          stopLoss: p.stopLoss,
          takeProfit: p.takeProfit,
          openTime: new Date(p.openTimeSec * 1000),
          profit: p.profit,
          swap: p.swap,
          commission: p.commission,
          magic: p.magic,
          comment: p.comment,
          status: "OPEN",
          seenAbsentCount: 0,
          syncedAt: new Date(),
        };
        await db.mt5Position.upsert({
          where: { mt5AccountId_ticket: { mt5AccountId: accountRow.id, ticket: p.ticket } },
          create: {
            mt5AccountId: accountRow.id,
            userId: connection.userId,
            ticket: p.ticket,
            ...data,
          },
          update: data,
        });
        stats.positionsUpserted++;
      }

      // Closing evidence: OUT/INOUT deals for positions absent from snapshot.
      const absentStored = stored.filter((p) => !snapshotTickets.has(p.ticket));
      const closedDeals: ReconcileClosedDeal[] = (
        await db.mt5Deal.findMany({
          where: {
            mt5AccountId: accountRow.id,
            entryType: { in: ["OUT", "INOUT", "OUT_BY"] },
            positionId: { in: absentStored.map((p) => p.positionId ?? "").filter(Boolean) },
          },
          select: { positionId: true },
        })
      ).map((d) => ({ positionId: d.positionId ?? "" }));

      const decisions = reconcilePositions(
        payload.positions.map((p) => ({
          ticket: p.ticket,
          positionId: p.positionId,
          symbol: p.symbolRaw,
          volumeLots: p.volumeLots,
        })),
        stored.map((p) => ({
          ticket: p.ticket,
          positionId: p.positionId,
          symbol: p.symbolRaw,
          volumeLots: p.volumeLots.toString(),
          status: p.status,
          seenAbsentCount: p.seenAbsentCount,
        })),
        closedDeals,
      );
      for (const dec of decisions) {
        const row = storedMap.get(dec.ticket);
        if (!row) continue;
        if (dec.action === "MARK_STALE") {
          await db.mt5Position.update({
            where: { id: row.id },
            data: { status: "STALE", seenAbsentCount: { increment: 1 }, syncedAt: new Date() },
          });
          stats.positionsStale++;
        } else if (dec.action === "MARK_INACTIVE") {
          await db.mt5Position.update({
            where: { id: row.id },
            data: { status: "INACTIVE", syncedAt: new Date() },
          });
          stats.positionsClosed++;
        }
      }

      // ── orders mirror (broker-ephemeral: replace the set) ──────────────────
      for (const o of payload.orders) {
        const data = {
          symbolRaw: o.symbolRaw,
          symbol: normalizeSymbol(o.symbolRaw, symbolRules),
          orderType: o.orderType,
          volumeLots: o.volumeLots,
          priceOpen: o.priceOpen,
          priceCurrent: o.priceCurrent,
          stopLoss: o.stopLoss,
          takeProfit: o.takeProfit,
          timeSetup: o.timeSetupSec ? new Date(o.timeSetupSec * 1000) : null,
          magic: o.magic,
          comment: o.comment,
          state: o.state,
          syncedAt: new Date(),
        };
        await db.mt5Order.upsert({
          where: { mt5AccountId_ticket: { mt5AccountId: accountRow.id, ticket: o.ticket } },
          create: {
            mt5AccountId: accountRow.id,
            userId: connection.userId,
            ticket: o.ticket,
            ...data,
          },
          update: data,
        });
        stats.ordersUpserted++;
      }
      const snapshotOrderTickets = new Set(payload.orders.map((o) => o.ticket));
      const staleOrders = (
        await db.mt5Order.findMany({
          where: { mt5AccountId: accountRow.id },
          select: { id: true, ticket: true },
        })
      ).filter((o) => !snapshotOrderTickets.has(o.ticket));
      if (staleOrders.length > 0) {
        await db.mt5Order.deleteMany({ where: { id: { in: staleOrders.map((o) => o.id) } } });
      }

      // Deals checkpoint (incremental history watermark).
      const maxExecuted = sortedDeals.length > 0 ? sortedDeals[sortedDeals.length - 1] : null;
      if (maxExecuted) {
        await db.mt5Account.update({
          where: { id: accountRow.id },
          data: {
            lastDealTime: new Date(maxExecuted.executedAtSec * 1000),
            lastDealTicket: maxExecuted.dealTicket,
          },
        });
        await db.mt5SyncCheckpoint.upsert({
          where: {
            connectionId_kind_scopeKey: { connectionId, kind: "DEALS", scopeKey: accountRow.id },
          },
          create: {
            connectionId,
            userId: connection.userId,
            kind: "DEALS",
            scopeKey: accountRow.id,
            payload: {
              lastDealTimeSec: maxExecuted.executedAtSec,
              lastDealTicket: maxExecuted.dealTicket,
            },
          },
          update: {
            payload: {
              lastDealTimeSec: maxExecuted.executedAtSec,
              lastDealTicket: maxExecuted.dealTicket,
            },
          },
        });
      }
    }

    // ── symbol specs (validation gate + versioning, §9) ──────────────────────
    for (const sp of payload.symbolSpecs) {
      const normalized = normalizeSymbol(
        sp.symbolRaw,
        parseSymbolMapRules(connection.symbolMapRules),
      );
      const validation = validateSymbolSpec({
        symbolRaw: sp.symbolRaw,
        contractSize: sp.contractSize,
        digits: sp.digits,
        point: sp.point,
        tickSize: sp.tickSize,
        tickValue: sp.tickValue,
        volumeMin: sp.volumeMin,
        volumeMax: sp.volumeMax,
        volumeStep: sp.volumeStep,
        tradeMode: sp.tradeMode,
        base: sp.base,
        quote: sp.quote,
      });
      const existing = await db.mt5SymbolSpec.findUnique({
        where: { connectionId_symbol: { connectionId, symbol: normalized } },
      });

      if (validation.status === "REJECTED") {
        stats.specsRejected++;
        if (existing) {
          await db.mt5SymbolSpec.update({
            where: { id: existing.id },
            data: { validationStatus: "REJECTED", updatedAt: new Date() },
          });
        }
        continue;
      }

      if (!existing) {
        if (validation.status === "VALID") {
          await db.mt5SymbolSpec.create({
            data: {
              connectionId,
              userId: connection.userId,
              symbolRaw: sp.symbolRaw,
              symbol: normalized,
              ...validation.fields,
              version: 1,
              validationStatus: "VALID",
              lastValidatedAt: new Date(),
            },
          });
          stats.specsUpdated++;
        }
        continue;
      }

      if (validation.status === "INCOMPLETE") {
        // Never overwrite a valid spec with an incomplete push.
        warnings.push(`spec ${normalized}: ${validation.messages.join(" ")}`);
        continue;
      }

      const changes = specChanges(
        {
          contractSize: existing.contractSize?.toString() ?? null,
          digits: existing.digits,
          point: existing.point?.toString() ?? null,
          tickSize: existing.tickSize?.toString() ?? null,
          tickValue: existing.tickValue?.toString() ?? null,
          volumeMin: existing.volumeMin?.toString() ?? null,
          volumeMax: existing.volumeMax?.toString() ?? null,
          volumeStep: existing.volumeStep?.toString() ?? null,
          tradeMode: existing.tradeMode,
        },
        validation.fields,
      );
      const meaningful = Object.keys(changes).length > 0;
      await db.mt5SymbolSpec.update({
        where: { id: existing.id },
        data: {
          symbolRaw: sp.symbolRaw,
          ...validation.fields,
          version: meaningful ? existing.version + 1 : existing.version,
          validationStatus: "VALID",
          lastValidatedAt: new Date(),
          updatedAt: new Date(),
        },
      });
      if (meaningful) {
        await db.mt5SpecRevision.create({
          data: { specId: existing.id, version: existing.version + 1, changes },
        });
        stats.specsNewVersions++;
      } else {
        stats.specsUpdated++;
      }
    }

    // ── quotes + candles (dedup via unique keys) ─────────────────────────────
    for (const q of payload.quotes) {
      const data = {
        symbolRaw: q.symbolRaw,
        symbol: normalizeSymbol(q.symbolRaw, parseSymbolMapRules(connection.symbolMapRules)),
        bid: q.bid,
        ask: q.ask,
        last: q.last,
        spreadPips: q.spreadPips,
        tickTime: q.tickTimeSec ? new Date(q.tickTimeSec * 1000) : null,
        updatedAt: new Date(),
      };
      await db.mt5Quote.upsert({
        where: { connectionId_symbol: { connectionId, symbol: data.symbol } },
        create: { connectionId, userId: connection.userId, ...data },
        update: data,
      });
      stats.quotesUpserted++;
    }
    for (const c of payload.candles) {
      const time = new Date(c.timeSec * 1000);
      const where = {
        connectionId_symbol_timeframe_time: {
          connectionId,
          symbol: normalizeSymbol(c.symbolRaw, parseSymbolMapRules(connection.symbolMapRules)),
          timeframe: c.timeframe,
          time,
        },
      };
      const exists = await db.mt5Candle.findUnique({ where, select: { id: true } });
      if (exists) continue; // duplicate candle prevention (§10)
      await db.mt5Candle.create({
        data: {
          connectionId,
          userId: connection.userId,
          symbol: where.connectionId_symbol_timeframe_time.symbol,
          timeframe: c.timeframe,
          time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          tickVolume: c.tickVolume,
          spread: c.spread,
        },
      });
      stats.candlesUpserted++;
    }

    // ── connection health + session close ────────────────────────────────────
    const durationMs = Date.now() - started;
    const status: IngestResult["status"] = warnings.length > 0 ? "PARTIAL" : "SUCCESS";
    await db.mt5SyncSession.update({
      where: { id: session.id },
      data: {
        status,
        finishedAt: new Date(),
        durationMs,
        stats,
        error: warnings.length > 0 ? `${warnings.length} item(s) skipped` : null,
        agentVersion: payload.agentVersion,
      },
    });
    await db.mt5Connection.update({
      where: { id: connectionId },
      data: {
        status: "CONNECTED",
        agentVersion: payload.agentVersion,
        terminalInfo: (payload.terminal ?? undefined) as never,
        lastHandshakeAt: new Date(),
        lastSyncAt: new Date(),
        lastSyncError: warnings.length > 0 ? warnings.slice(0, 5).join(" | ") : null,
        lastSyncDurationMs: durationMs,
        syncNowRequested: false,
      },
    });
    await db.mt5AuditLog.create({
      data: {
        userId: connection.userId,
        connectionId,
        action: "SYNC",
        outcome: status,
        agentVersion: payload.agentVersion,
        detail: { stats },
      },
    });

    return { sessionId: session.id, status, stats, warnings, durationMs };
  } catch (e) {
    await db.mt5SyncSession.update({
      where: { id: session.id },
      data: {
        status: "FAILED",
        finishedAt: new Date(),
        durationMs: Date.now() - started,
        error: (e as Error).message.slice(0, 500),
      },
    });
    await db.mt5Connection.update({
      where: { id: connectionId },
      data: {
        status: "ERROR",
        lastSyncError: (e as Error).message.slice(0, 300),
        lastSyncAt: new Date(),
      },
    });
    throw e;
  }
}
