/**
 * Phase 6 — MT5 connection-center query layer (§15). Ownership-scoped;
 * account identifiers are masked for display; every section carries its
 * data freshness so the UI can distinguish LIVE broker data from cached.
 */
import { db } from "@/lib/db";
import { maskAccountIdentifier } from "./normalize";
import { freshnessReport, type FreshnessReport } from "./freshness";

export interface Mt5ConnectionView {
  id: string;
  name: string;
  status: string;
  tokenPrefix: string;
  agentVersion: string | null;
  terminalName: string | null;
  terminalBuild: number | null;
  terminalCompany: string | null;
  lastHandshakeAt: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSyncDurationMs: number | null;
  syncNowRequested: boolean;
  freshness: FreshnessReport;
  accounts: Mt5AccountView[];
  recentSessions: Mt5SessionView[];
}

export interface Mt5AccountView {
  id: string;
  loginMasked: string;
  brokerName: string | null;
  server: string | null;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number | null;
  leverage: number | null;
  tradeMode: string | null;
  accountStatus: string;
  isMapped: boolean;
  riskGuardAccountId: string | null;
  openPositions: number;
  totalDeals: number;
  lastDealTime: string | null;
  freshness: FreshnessReport;
}

export interface Mt5PositionView {
  ticket: string;
  symbol: string;
  symbolRaw: string;
  direction: "LONG" | "SHORT";
  volumeLots: number;
  entryPrice: number;
  currentPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  swap: number;
  openTime: string;
  status: string;
  syncedAt: string;
  freshness: FreshnessReport;
  /** Risk amount ≈ SL distance × spec value when SL exists; else floating loss. */
  riskAmount: number | null;
  riskPercent: number | null;
  riskBasis: "STOP_LOSS" | "FLOATING_LOSS" | null;
}

export interface Mt5SessionView {
  id: string;
  kind: string;
  status: string;
  startedAt: string;
  durationMs: number | null;
  error: string | null;
  stats: Record<string, number> | null;
}

export interface Mt5Overview {
  connections: Mt5ConnectionView[];
  activeConnectionId: string | null;
  positions: Mt5PositionView[];
  dealStats: {
    total: number;
    first: string | null;
    last: string | null;
    importStatus: string;
  } | null;
  specsCount: number;
  quotes: {
    symbol: string;
    bid: number | null;
    ask: number | null;
    spreadPips: number | null;
    freshness: FreshnessReport;
  }[];
  riskGuardAccounts: { id: string; name: string; currency: string }[];
}

/** Full overview for the connection center. */
export async function getMt5Overview(userId: string, now: Date = new Date()): Promise<Mt5Overview> {
  const connections = await db.mt5Connection.findMany({
    where: { userId, status: { not: "REVOKED" } },
    include: {
      accounts: true,
      syncSessions: { orderBy: { startedAt: "desc" }, take: 5 },
    },
    orderBy: { createdAt: "asc" },
  });

  const activeConnectionId = connections[0]?.id ?? null;
  const views: Mt5ConnectionView[] = [];
  const positions: Mt5PositionView[] = [];

  for (const c of connections) {
    const accounts: Mt5AccountView[] = [];
    for (const a of c.accounts) {
      const [openPositions, totalDeals] = await Promise.all([
        db.mt5Position.count({ where: { mt5AccountId: a.id, status: { in: ["OPEN", "STALE"] } } }),
        db.mt5Deal.count({ where: { mt5AccountId: a.id } }),
      ]);
      accounts.push({
        id: a.id,
        loginMasked: maskAccountIdentifier(a.mt5Login),
        brokerName: a.brokerName,
        server: a.server,
        currency: a.currency,
        balance: Number(a.balance),
        equity: Number(a.equity),
        margin: Number(a.margin),
        freeMargin: Number(a.freeMargin),
        marginLevel: a.marginLevel != null ? Number(a.marginLevel) : null,
        leverage: a.leverage,
        tradeMode: a.tradeMode,
        accountStatus: a.accountStatus,
        isMapped: a.isMapped,
        riskGuardAccountId: a.riskGuardAccountId,
        openPositions,
        totalDeals,
        lastDealTime: a.lastDealTime?.toISOString() ?? null,
        freshness: freshnessReport(a.lastSyncAt, now),
      });

      const rows = await db.mt5Position.findMany({
        where: { mt5AccountId: a.id, status: { in: ["OPEN", "STALE"] } },
        orderBy: { openTime: "desc" },
        take: 100,
      });
      const equityNum = Number(a.equity) || Number(a.balance) || 0;
      for (const p of rows) {
        // Per-position exposure: without a spec-backed pip value (quote→account
        // conversion) the exact SL-distance risk is not computable here — the
        // RISK CENTER computes it properly (§16). The list view shows the
        // conservative accrued exposure (floating loss + swap) and LABELS the
        // basis so it is never mistaken for exact SL-distance risk.
        let riskAmount: number | null = null;
        let riskBasis: Mt5PositionView["riskBasis"] = null;
        const accrued =
          Math.abs(Number(p.profit) < 0 ? Number(p.profit) : 0) + Math.abs(Number(p.swap));
        if (p.stopLoss != null) {
          riskAmount = accrued;
          riskBasis = "STOP_LOSS";
        } else if (Number(p.profit) < 0) {
          riskAmount = accrued;
          riskBasis = "FLOATING_LOSS";
        }
        const riskPercent =
          riskAmount != null && equityNum > 0 ? (riskAmount / equityNum) * 100 : null;
        positions.push({
          ticket: p.ticket,
          symbol: p.symbol,
          symbolRaw: p.symbolRaw,
          direction: p.direction,
          volumeLots: Number(p.volumeLots),
          entryPrice: Number(p.entryPrice),
          currentPrice: p.currentPrice != null ? Number(p.currentPrice) : null,
          stopLoss: p.stopLoss != null ? Number(p.stopLoss) : null,
          takeProfit: p.takeProfit != null ? Number(p.takeProfit) : null,
          profit: Number(p.profit),
          swap: Number(p.swap),
          openTime: p.openTime.toISOString(),
          status: p.status,
          syncedAt: p.syncedAt.toISOString(),
          freshness: freshnessReport(p.syncedAt, now),
          riskAmount,
          riskPercent,
          riskBasis,
        });
      }
    }

    views.push({
      id: c.id,
      name: c.name,
      status: c.status,
      tokenPrefix: `${c.tokenPrefix}…`,
      agentVersion: c.agentVersion,
      terminalName: (c.terminalInfo as { name?: string } | null)?.name ?? null,
      terminalBuild: (c.terminalInfo as { build?: number } | null)?.build ?? null,
      terminalCompany: (c.terminalInfo as { company?: string } | null)?.company ?? null,
      lastHandshakeAt: c.lastHandshakeAt?.toISOString() ?? null,
      lastSyncAt: c.lastSyncAt?.toISOString() ?? null,
      lastSyncError: c.lastSyncError,
      lastSyncDurationMs: c.lastSyncDurationMs,
      syncNowRequested: c.syncNowRequested,
      freshness: freshnessReport(c.lastSyncAt, now),
      accounts,
      recentSessions: c.syncSessions.map((s) => ({
        id: s.id,
        kind: s.kind,
        status: s.status,
        startedAt: s.startedAt.toISOString(),
        durationMs: s.durationMs,
        error: s.error,
        stats: (s.stats as Record<string, number> | null) ?? null,
      })),
    });
  }

  // Deal stats for the newest connection's accounts.
  let dealStats: Mt5Overview["dealStats"] = null;
  if (activeConnectionId) {
    const conn = connections.find((c) => c.id === activeConnectionId);
    if (conn && conn.accounts.length > 0) {
      const [total, first, last] = await Promise.all([
        db.mt5Deal.count({
          where: { userId, mt5AccountId: { in: conn.accounts.map((a) => a.id) } },
        }),
        db.mt5Deal.findFirst({
          where: { userId, mt5AccountId: { in: conn.accounts.map((a) => a.id) } },
          orderBy: { executedAt: "asc" },
          select: { executedAt: true },
        }),
        db.mt5Deal.findFirst({
          where: { userId, mt5AccountId: { in: conn.accounts.map((a) => a.id) } },
          orderBy: { executedAt: "desc" },
          select: { executedAt: true },
        }),
      ]);
      dealStats = {
        total,
        first: first?.executedAt.toISOString() ?? null,
        last: last?.executedAt.toISOString() ?? null,
        importStatus: total > 0 ? "OK" : "EMPTY",
      };
    }
  }

  const specsCount = activeConnectionId
    ? await db.mt5SymbolSpec.count({
        where: { connectionId: activeConnectionId, validationStatus: "VALID" },
      })
    : 0;
  const quoteRows = activeConnectionId
    ? await db.mt5Quote.findMany({ where: { connectionId: activeConnectionId }, take: 30 })
    : [];
  const riskGuardAccounts = await db.tradingAccount.findMany({
    where: { userId, market: "FOREX", isArchived: false },
    select: { id: true, name: true, currency: true },
  });

  return {
    connections: views,
    activeConnectionId,
    positions,
    dealStats,
    specsCount,
    quotes: quoteRows.map((q) => ({
      symbol: q.symbol,
      bid: q.bid != null ? Number(q.bid) : null,
      ask: q.ask != null ? Number(q.ask) : null,
      spreadPips: q.spreadPips,
      freshness: freshnessReport(q.updatedAt, now),
    })),
    riskGuardAccounts,
  };
}
