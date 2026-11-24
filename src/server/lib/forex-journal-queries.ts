/**
 * Phase 5 — Forex journal & analytics query layer (server-only).
 *
 * Ownership-scoped reads (rule #3): every query filters by the verified
 * userId. Analytics are built per-account (single currency); the portfolio
 * layer handles cross-account combination with explicit conversion.
 *
 * Binary trades are NEVER read here; binary analytics live in
 * `src/lib/analytics/` + `src/server/lib/analytics.ts`.
 */
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import {
  computeForexMetrics,
  breakdown,
  computeEquityCurve,
  sessionBreakdown,
  computeQualityReport,
  combineForexAccounts,
  generateInsights,
  resolveSession,
  type AnalyticsTradeInput,
  type BreakdownTrade,
} from "@/lib/forex-analytics";

export interface ForexTradeListFilters {
  accountId?: string;
  from?: Date;
  to?: Date;
  symbol?: string;
  direction?: "LONG" | "SHORT";
  strategyId?: string;
  setupType?: string;
  session?: string;
  outcome?: "WIN" | "LOSS" | "TIE";
  status?: string;
  tag?: string;
}

/** Journal list (§7): filtered, newest first, with review summary. */
export async function listForexTrades(
  userId: string,
  filters: ForexTradeListFilters = {},
  take = 200,
) {
  const where = {
    userId,
    market: "FOREX" as const,
    ...(filters.accountId ? { tradingAccountId: filters.accountId } : {}),
    ...(filters.from || filters.to
      ? {
          openedAt: {
            ...(filters.from ? { gte: filters.from } : {}),
            ...(filters.to ? { lte: filters.to } : {}),
          },
        }
      : {}),
    ...(filters.symbol
      ? { asset: { contains: filters.symbol.replace(/[\s/\-_.]/g, "").toUpperCase() } }
      : {}),
    ...(filters.direction ? { forexDetail: { direction: filters.direction } } : {}),
    ...(filters.strategyId ? { forexDetail: { strategyId: filters.strategyId } } : {}),
    ...(filters.setupType ? { forexDetail: { setupType: filters.setupType } } : {}),
    ...(filters.session ? { forexDetail: { session: filters.session } } : {}),
    ...(filters.status ? { forexDetail: { status: filters.status } } : {}),
    ...(filters.outcome ? { result: filters.outcome } : {}),
  };
  const trades = await db.trade.findMany({
    where,
    include: {
      forexDetail: { include: { strategy: { select: { id: true, name: true } } } },
      tradingAccount: { select: { id: true, name: true, currency: true } },
    },
    orderBy: { openedAt: "desc" },
    take,
  });
  const list = trades.filter(
    (t) => t.forexDetail && (!filters.tag || t.forexDetail.tags.includes(filters.tag)),
  );
  return list;
}

/** Full journal detail (§7): executions, attachments, review, related risk events. */
export async function getForexTradeDetail(userId: string, tradeId: string) {
  const trade = await db.trade.findFirst({
    where: { id: tradeId, userId, market: "FOREX" },
    include: {
      forexDetail: { include: { strategy: true } },
      forexCloseExecutions: { orderBy: { exitAt: "asc" } },
      tradeAttachments: { orderBy: { createdAt: "asc" } },
      tradingAccount: { select: { id: true, name: true, currency: true } },
    },
  });
  if (!trade) return null;
  // Related risk events (Phase 4) via the proposal reference.
  const riskEvents = await db.forexRiskEvent.findMany({
    where: { userId, proposedTradeId: tradeId },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  return {
    trade,
    executions: trade.forexCloseExecutions,
    attachments: trade.tradeAttachments,
    riskEvents,
  };
}

export interface ForexAnalyticsFilters {
  accountId?: string;
  from?: Date;
  to?: Date;
}

export interface ForexAnalyticsBundle {
  metrics: ReturnType<typeof computeForexMetrics>;
  bySymbol: ReturnType<typeof breakdown>;
  byDirection: ReturnType<typeof breakdown>;
  byStrategy: ReturnType<typeof breakdown>;
  bySetupType: ReturnType<typeof breakdown>;
  byTimeframe: ReturnType<typeof breakdown>;
  bySession: ReturnType<typeof breakdown>;
  byWeekday: ReturnType<typeof breakdown>;
  byMonth: ReturnType<typeof breakdown>;
  byHolding: ReturnType<typeof breakdown>;
  byRisk: ReturnType<typeof breakdown>;
  byRR: ReturnType<typeof breakdown>;
  byQuality: ReturnType<typeof breakdown>;
  equity: ReturnType<typeof computeEquityCurve>;
  sessionsDetailed: ReturnType<typeof sessionBreakdown>;
  quality: ReturnType<typeof computeQualityReport>;
  insights: ReturnType<typeof generateInsights>;
  currency: string;
  assumptions: string[];
}

/** Build the full analytics bundle for ONE account (single currency, §9/§10/§13). */
export async function getForexAnalytics(
  userId: string,
  accountId: string,
  filters: ForexAnalyticsFilters = {},
): Promise<ForexAnalyticsBundle | null> {
  const account = await db.tradingAccount.findFirst({
    where: { id: accountId, userId },
    select: {
      id: true,
      currency: true,
      currentBalance: true,
      user: { select: { timezone: true } },
    },
  });
  if (!account) return null;
  const currency = account.currency;
  const timeZone = account.user.timezone || "UTC";

  const rows = await db.trade.findMany({
    where: {
      tradingAccountId: accountId,
      userId,
      market: "FOREX",
      ...(filters.from || filters.to
        ? {
            openedAt: {
              ...(filters.from ? { gte: filters.from } : {}),
              ...(filters.to ? { lte: filters.to } : {}),
            },
          }
        : {}),
    },
    include: {
      forexDetail: { include: { strategy: { select: { name: true } } } },
      forexCloseExecutions: { orderBy: { exitAt: "asc" } },
    },
    orderBy: { openedAt: "asc" },
  });

  const open = rows.filter((t) => t.result === "OPEN").length;
  const closedRows = rows.filter((t) => t.result !== "OPEN" && t.closedAt !== null);

  // Net P&L per trade: the spine stores cumulative realized P&L.
  const analyticsTrades: (AnalyticsTradeInput & BreakdownTrade)[] = closedRows.map((t) => {
    const d = t.forexDetail;
    const holdingMinutes = d?.exitAt ? (d.exitAt.getTime() - t.openedAt.getTime()) / 60_000 : null;
    return {
      tradeId: t.id,
      netPnl: Number(t.profitLoss),
      rMultiple: d?.rMultiple ?? null,
      riskPct: d?.plannedRiskPct != null ? Number(d.plannedRiskPct) : null,
      openedAt: t.openedAt,
      closedAt: t.closedAt,
      lots: d ? Number(d.volumeLots) : null,
      pips: d?.realizedPips ?? d?.pipsMoved ?? null,
      symbol: t.asset,
      direction: d?.direction ?? null,
      strategyName: d?.strategy?.name ?? null,
      setupType: d?.setupType ?? null,
      timeframe: t.timeframe ?? null,
      session: d?.session ?? resolveSession(t.openedAt, { userTimeZone: timeZone }),
      plannedRR: d?.plannedRR != null ? Number(d.plannedRR) : null,
      // Quality score filled by the quality pass below (breakdown reuse).
      qualityScore: null,
    };
  });

  const metrics = computeForexMetrics(analyticsTrades);

  const quality = computeQualityReport(
    rows.map((t) => ({
      tradeId: t.id,
      followedPlan: t.followedPlan,
      setupQuality: t.forexDetail?.setupQuality ?? null,
      executionQuality: t.forexDetail?.executionQuality ?? null,
      disciplineScore: t.forexDetail?.disciplineScore ?? null,
      ruleViolations: t.forexDetail?.ruleViolations ?? [],
      netPnl: t.result === "OPEN" ? null : Number(t.profitLoss),
      closed: t.result !== "OPEN",
    })),
  );
  const scoreById = new Map(quality.trades.map((q) => [q.tradeId, q.score]));
  for (const t of analyticsTrades) t.qualityScore = scoreById.get(t.tradeId) ?? null;

  const equity = computeEquityCurve(
    closedRows.map((t) => ({
      tradeId: t.id,
      closedAt: t.closedAt as Date,
      netPnl: Number(t.profitLoss),
    })),
    { startBalance: 0, userTimeZone: timeZone },
  );

  const sessionsDetailed = sessionBreakdown(analyticsTrades, { userTimeZone: timeZone });

  const byStrategy = breakdown("STRATEGY", analyticsTrades);
  const { insights, notes: insightNotes } = generateInsights({
    metrics,
    byStrategy,
    bySession: breakdown("SESSION", analyticsTrades),
    bySymbol: breakdown("SYMBOL", analyticsTrades),
    quality,
    avgRiskPct: metrics.avgRiskPct,
  });

  return {
    metrics,
    bySymbol: breakdown("SYMBOL", analyticsTrades),
    byDirection: breakdown("DIRECTION", analyticsTrades),
    byStrategy,
    bySetupType: breakdown("SETUP_TYPE", analyticsTrades),
    byTimeframe: breakdown("TIMEFRAME", analyticsTrades),
    bySession: breakdown("SESSION", analyticsTrades),
    byWeekday: breakdown("WEEKDAY", analyticsTrades),
    byMonth: breakdown("MONTH", analyticsTrades),
    byHolding: breakdown("HOLDING_BUCKET", analyticsTrades),
    byRisk: breakdown("RISK_BUCKET", analyticsTrades),
    byRR: breakdown("RR_CATEGORY", analyticsTrades),
    byQuality: breakdown("QUALITY_BUCKET", analyticsTrades),
    equity,
    sessionsDetailed,
    quality,
    insights: { insights, notes: insightNotes },
    currency,
    assumptions: [
      `Analytics cover closed positions only; ${open} open position(s) excluded (never treated as closed).`,
      "Session labels come from the trade's entry time (DST-aware); day/month buckets use the account timezone.",
      "Equity curve is realized-only — Phase 5 has no live prices, so unrealized P&L is not drawn (disclosed).",
      ...metrics.notes,
      ...equity.notes,
      ...quality.notes,
    ],
  };
}

/** Portfolio view across the user's forex accounts (§14 — currency-safe). */
export async function getForexPortfolio(userId: string, targetCurrency?: string) {
  const accounts = await db.tradingAccount.findMany({
    where: { userId, market: "FOREX", isArchived: false },
    select: { id: true, name: true, currency: true, user: { select: { timezone: true } } },
  });
  if (accounts.length === 0) return null;

  const { buildReferenceRateProvider } = await import("@/server/lib/forex-calculators");
  const rateProvider = buildReferenceRateProvider();
  const target = (targetCurrency ?? accounts[0].currency).toUpperCase();

  const inputs: {
    accountId: string;
    accountName: string;
    currency: string;
    trades: AnalyticsTradeInput[];
  }[] = [];
  for (const a of accounts) {
    const closed = await db.trade.findMany({
      where: {
        tradingAccountId: a.id,
        userId,
        market: "FOREX",
        result: { not: "OPEN" },
        closedAt: { not: null },
      },
      select: {
        id: true,
        profitLoss: true,
        openedAt: true,
        closedAt: true,
        forexDetail: {
          select: { rMultiple: true, plannedRiskPct: true, volumeLots: true, realizedPips: true },
        },
      },
      orderBy: { closedAt: "asc" },
    });
    inputs.push({
      accountId: a.id,
      accountName: a.name,
      currency: a.currency,
      trades: closed.map<AnalyticsTradeInput>((t) => ({
        tradeId: t.id,
        netPnl: Number(t.profitLoss),
        rMultiple: t.forexDetail?.rMultiple ?? null,
        riskPct:
          t.forexDetail?.plannedRiskPct != null ? Number(t.forexDetail.plannedRiskPct) : null,
        openedAt: t.openedAt,
        closedAt: t.closedAt,
        lots: t.forexDetail ? Number(t.forexDetail.volumeLots) : null,
        pips: t.forexDetail?.realizedPips ?? null,
      })),
    });
  }

  const portfolio = combineForexAccounts(inputs, { targetCurrency: target, rateProvider });
  return {
    portfolio,
    binaryIsolationNote:
      "Binary Options metrics are computed by their own provider and are never combined with forex price/P&L statistics (Phase 2 contract).",
  };
}
