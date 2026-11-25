/**
 * Phase 4 — Forex risk evaluation service (server orchestration).
 *
 * Loads the ownership-scoped context (account, profile, open positions,
 * today's activity, equity snapshots, violation history), runs the PURE
 * Phase 4 engines (src/lib/forex-risk/*) with the VERIFIED Phase 3
 * calculations, aggregates one decision and persists the audit trail:
 *   - ForexRiskEvent rows for every evaluation that fired ≥ 1 rule;
 *   - AccountEquitySnapshot rows (drawdown peaks — never reconstructed
 *     from trade rows).
 *
 * Market separation (§16): the unified engine dispatches by market —
 * FOREX proposals hit THIS engine; BINARY_OPTIONS proposals hit the legacy
 * path unchanged. Forex rules never see binary trades and vice versa.
 *
 * Honest-data rules honored throughout:
 *   - No live market data exists in Phase 4 → remaining stop risk is priced
 *     at entry and unrealized daily P&L is excluded, each with an explicit
 *     disclosed assumption (never a fabricated price).
 *   - Correlation runs ONLY when a caller supplies return series (§10) —
 *     with no provider configured the check reports inactive rather than
 *     inventing coefficients.
 */
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { db } from "@/lib/db";
import {
  resolveInstrumentSpec,
  createStaticRateProvider,
  type ForexInstrumentSpec,
  type StaticRateInput,
} from "@/lib/forex";
import {
  aggregateDecision,
  finalizeForexDecision,
  emptyForexRiskProfile,
  parseForexRiskProfile,
  effectivePerTradeBudget,
  resolveRuleAction,
  type ForexRiskDecision,
  type ForexRiskProfileConfig,
  type ForexRuleViolation,
  type ForexRemainingRiskBudget,
} from "@/lib/forex-risk";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import { evaluateNewsRuleForProposal } from "@/server/lib/calendar/news-rule";
import { evaluateTradeRiskLimits } from "@/lib/forex-risk/trade-risk";
import { evaluateOpenRisk, type OpenPositionInput } from "@/lib/forex-risk/open-risk";
import { evaluateDailyLoss, startOfDayUtc } from "@/lib/forex-risk/daily-loss";
import { evaluateDrawdown, type EquitySnapshotInput } from "@/lib/forex-risk/drawdown";
import {
  evaluateMarginProtection,
  type MarginPositionInput,
} from "@/lib/forex-risk/margin-protection";
import {
  evaluateCurrencyExposure,
  type ExposurePositionInput,
} from "@/lib/forex-risk/currency-exposure";
import { evaluateDiscipline, type ClosedTradeInput } from "@/lib/forex-risk/discipline";

// ─── Category mapping (§13 event categories) ────────────────────────────────

const CATEGORY_BY_CODE: Record<string, string> = {
  TRADE_RISK_EXCEEDS_LIMIT: "TRADE_RISK_EXCEEDED",
  TRADE_RISK_INVALID: "TRADE_RISK_EXCEEDED",
  TRADE_SIZE_LIMIT: "TRADE_RISK_EXCEEDED",
  MIN_STOP_LOSS_DISTANCE: "TRADE_RISK_EXCEEDED",
  TRADE_RISK_MISSING_STOP_LOSS: "MISSING_STOP_LOSS",
  DAILY_LOSS_LIMIT: "DAILY_LOSS_LIMIT_REACHED",
  DAILY_LOSS_AMOUNT_LIMIT: "DAILY_LOSS_LIMIT_REACHED",
  DAILY_PROFIT_TARGET_REACHED: "DAILY_LOSS_LIMIT_REACHED",
  DAILY_DRAWDOWN_LIMIT: "DRAWDOWN_LIMIT_REACHED",
  WEEKLY_DRAWDOWN_LIMIT: "DRAWDOWN_LIMIT_REACHED",
  MONTHLY_DRAWDOWN_LIMIT: "DRAWDOWN_LIMIT_REACHED",
  MAX_DRAWDOWN_LIMIT: "DRAWDOWN_LIMIT_REACHED",
  OPEN_RISK_LIMIT_EXCEEDED: "OPEN_RISK_LIMIT_REACHED",
  MAX_OPEN_POSITIONS_EXCEEDED: "OPEN_RISK_LIMIT_REACHED",
  AGGREGATE_EXPOSURE_EXCEEDED: "OPEN_RISK_LIMIT_REACHED",
  MARGIN_UTILIZATION_WARNING: "MARGIN_LIMIT_WARNING",
  MARGIN_INSUFFICIENT: "MARGIN_LIMIT_WARNING",
  MARGIN_DATA_UNAVAILABLE: "MARGIN_LIMIT_WARNING",
  CURRENCY_CONCENTRATION: "CURRENCY_CONCENTRATION",
  CORRELATION_CONCENTRATION: "CORRELATION_WARNING",
  MAX_CONSECUTIVE_LOSSES: "LOSS_STREAK",
  LOSS_STREAK: "LOSS_STREAK",
  NEWS_BLACKOUT: "NEWS_BLACKOUT",
  NEWS_CALENDAR_UNAVAILABLE: "NEWS_BLACKOUT",
  MAX_TRADES_PER_DAY: "TRADE_FREQUENCY_LIMIT",
  COOLDOWN_ACTIVE: "TRADE_FREQUENCY_LIMIT",
  ACTIVE_LOCKOUT: "TRADE_FREQUENCY_LIMIT",
};

function categoryFor(code: string): string {
  return CATEGORY_BY_CODE[code] ?? "TRADE_RISK_EXCEEDED";
}

// ─── Profile loading ─────────────────────────────────────────────────────────

/** Parse a DB row into the pure config (missing row → all-disabled profile). */
function configFromRow(
  row: {
    maxRiskPerTradePercent: Decimal | null;
    maxFixedCashRisk: Decimal | null;
    maxLots: Decimal | null;
    minStopLossPips: Decimal | null;
    requireStopLoss: boolean;
    maxDailyLossPercent: Decimal | null;
    maxDailyLossAmount: Decimal | null;
    maxTradesPerDay: number | null;
    maxConsecutiveLosses: number | null;
    dailyProfitLockPercent: Decimal | null;
    dailyLossBasis: string;
    maxTotalOpenRiskPercent: Decimal | null;
    maxTotalOpenRiskAmount: Decimal | null;
    maxOpenPositions: number | null;
    maxAggregateExposure: Decimal | null;
    maxMarginUtilizationPercent: Decimal | null;
    minFreeMargin: Decimal | null;
    maxDailyDrawdownPercent: Decimal | null;
    maxWeeklyDrawdownPercent: Decimal | null;
    maxMonthlyDrawdownPercent: Decimal | null;
    maxDrawdownPercent: Decimal | null;
    drawdownBasis: string;
    maxNetCurrencyExposurePercent: Decimal | null;
    correlationThreshold: Decimal | null;
    missingStopLossPolicy: string;
    cooldownMinutes: number | null;
    lockoutMinutes: number | null;
    lossStreakRiskReductionPercent: Decimal | null;
    ruleOverrides: unknown;
    version: number;
  } | null,
): ForexRiskProfileConfig {
  if (!row) return emptyForexRiskProfile(1);
  return parseForexRiskProfile({
    maxRiskPerTradePercent: row.maxRiskPerTradePercent?.toString() ?? null,
    maxFixedCashRisk: row.maxFixedCashRisk?.toString() ?? null,
    maxLots: row.maxLots?.toString() ?? null,
    minStopLossPips: row.minStopLossPips?.toString() ?? null,
    requireStopLoss: row.requireStopLoss,
    maxDailyLossPercent: row.maxDailyLossPercent?.toString() ?? null,
    maxDailyLossAmount: row.maxDailyLossAmount?.toString() ?? null,
    maxTradesPerDay: row.maxTradesPerDay,
    maxConsecutiveLosses: row.maxConsecutiveLosses,
    dailyProfitLockPercent: row.dailyProfitLockPercent?.toString() ?? null,
    lossBasis:
      row.dailyLossBasis === "REALIZED_ONLY" ? "REALIZED_ONLY" : "REALIZED_PLUS_UNREALIZED",
    maxTotalOpenRiskPercent: row.maxTotalOpenRiskPercent?.toString() ?? null,
    maxTotalOpenRiskAmount: row.maxTotalOpenRiskAmount?.toString() ?? null,
    maxOpenPositions: row.maxOpenPositions,
    maxAggregateExposure: row.maxAggregateExposure?.toString() ?? null,
    maxMarginUtilizationPercent: row.maxMarginUtilizationPercent?.toString() ?? null,
    minFreeMargin: row.minFreeMargin?.toString() ?? null,
    maxDailyDrawdownPercent: row.maxDailyDrawdownPercent?.toString() ?? null,
    maxWeeklyDrawdownPercent: row.maxWeeklyDrawdownPercent?.toString() ?? null,
    maxMonthlyDrawdownPercent: row.maxMonthlyDrawdownPercent?.toString() ?? null,
    maxDrawdownPercent: row.maxDrawdownPercent?.toString() ?? null,
    drawdownBasis: row.drawdownBasis === "BALANCE" ? "BALANCE" : "EQUITY",
    maxNetCurrencyExposurePercent: row.maxNetCurrencyExposurePercent?.toString() ?? null,
    correlationThreshold: row.correlationThreshold?.toString() ?? null,
    missingStopLossPolicy:
      row.missingStopLossPolicy === "REFERENCE_PRICE" ? "REFERENCE_PRICE" : "FULL_PER_TRADE_BUDGET",
    cooldownMinutes: row.cooldownMinutes,
    lockoutMinutes: row.lockoutMinutes,
    lossStreakRiskReductionPercent: row.lossStreakRiskReductionPercent?.toString() ?? null,
    ruleOverrides: (row.ruleOverrides as ForexRiskProfileConfig["ruleOverrides"]) ?? {},
    version: row.version,
  });
}

/** Load (or synthesize) the profile config for an account. */
export async function loadForexRiskConfig(
  tradingAccountId: string,
): Promise<ForexRiskProfileConfig> {
  const row = await db.forexRiskProfile.findUnique({ where: { tradingAccountId } });
  return configFromRow(row);
}

// ─── Context loading ─────────────────────────────────────────────────────────

const SPEC_CACHE = new Map<string, ForexInstrumentSpec>();

/**
 * Journal spellings vary by broker ("EUR/USD", "eur-usd", "EURUSD.m").
 * Spec lookup normalizes separators; the raw spelling is preserved on
 * journal rows (Phase 2 behavior unchanged).
 */
function normalizeSymbol(symbol: string): string {
  return symbol.replace(/[\s/\-_.]/g, "").toUpperCase();
}

async function specForSymbol(symbol: string): Promise<ForexInstrumentSpec | null> {
  const upper = normalizeSymbol(symbol);
  const cached = SPEC_CACHE.get(upper);
  if (cached) return cached;
  const instrument =
    (await db.instrument.findUnique({ where: { symbol: upper } })) ??
    (await db.instrument.findFirst({ where: { symbol: { in: [symbol, symbol.toUpperCase()] } } }));
  // No DB row → symbol only: the built-in defaults fill every field.
  // (Never pass empty base/quote placeholders — they would override the
  // builtin and fail BAD_BASE_QUOTE.)
  const resolved = resolveInstrumentSpec(
    instrument?.contractSize != null
      ? {
          symbol: instrument.symbol,
          displayName: instrument.symbol,
          base: instrument.base,
          quote: instrument.quote,
          pipSize: instrument.pipSize,
          contractSize: instrument.contractSize,
          volumeMin: instrument.volumeMin ?? undefined,
          volumeMax: instrument.volumeMax ?? undefined,
          volumeStep: instrument.volumeStep ?? undefined,
          commissionPerLot: instrument.commissionPerLot ?? null,
          source: "DB_INSTRUMENT",
        }
      : { symbol: upper },
  );
  if (!resolved.ok) return null;
  SPEC_CACHE.set(upper, resolved.spec);
  return resolved.spec;
}

export interface ForexRiskContext {
  accountId: string;
  userId: string;
  accountCurrency: string;
  timeZone: string;
  config: ForexRiskProfileConfig;
  equity: number;
  balance: number;
  accountLeverage: number | null;
  openPositions: OpenPositionInput[];
  marginPositions: MarginPositionInput[];
  exposurePositions: ExposurePositionInput[];
  tradesToday: number;
  realizedPnlToday: number;
  commissionsToday: number;
  swapToday: number;
  depositsToday: number;
  withdrawalsToday: number;
  closedTrades: ClosedTradeInput[];
  snapshots: EquitySnapshotInput[];
  lastViolationAt: Date | null;
  lastBlockSeverity: string | null;
  now: Date;
  assumptions: string[];
}

/** Load everything the engines need, ownership-scoped (rule #3). */
export async function loadForexRiskContext(
  userId: string,
  tradingAccountId: string,
  opts: { now?: Date } = {},
): Promise<ForexRiskContext | null> {
  const now = opts.now ?? new Date();
  const account = await db.tradingAccount.findFirst({
    where: { id: tradingAccountId, userId },
    select: {
      id: true,
      currency: true,
      marginCurrency: true,
      currentBalance: true,
      equity: true,
      leverage: true,
      user: { select: { timezone: true } },
    },
  });
  if (!account) return null;

  const config = await loadForexRiskConfig(tradingAccountId);
  const timeZone = account.user.timezone || "UTC";
  const currency = (account.marginCurrency ?? account.currency).toUpperCase();
  const equity = account.equity != null ? Number(account.equity) : Number(account.currentBalance);
  const balance = Number(account.currentBalance);
  const assumptions: string[] = [];

  // Open positions (unique Trade rows — the engine never merges ids).
  const openTrades = await db.trade.findMany({
    where: { tradingAccountId, userId, market: "FOREX", result: "OPEN" },
    include: { forexDetail: true },
    orderBy: { openedAt: "asc" },
  });
  const openPositions: OpenPositionInput[] = [];
  const marginPositions: MarginPositionInput[] = [];
  const exposurePositions: ExposurePositionInput[] = [];
  const unresolvableSymbols = new Set<string>();
  for (const t of openTrades) {
    const d = t.forexDetail;
    if (!d) continue;
    const spec = await specForSymbol(t.asset);
    if (!spec) {
      unresolvableSymbols.add(t.asset);
      continue;
    }
    const entry = Number(d.entryPrice);
    const sl = d.stopLoss != null ? Number(d.stopLoss) : null;
    // No live prices in Phase 4: remaining stop risk is priced at ENTRY —
    // disclosed, never a fabricated current price.
    openPositions.push({
      tradeId: t.id,
      symbol: t.asset,
      spec,
      direction: d.direction === "SHORT" ? "SHORT" : "LONG",
      volumeLots: Number(d.volumeLots),
      entryPrice: entry,
      stopLossPrice: sl,
      currentPrice: null,
      accruedFees: Number(d.commission) + Number(d.swap),
    });
    marginPositions.push({
      tradeId: t.id,
      symbol: t.asset,
      spec,
      direction: d.direction === "SHORT" ? "SHORT" : "LONG",
      volumeLots: Number(d.volumeLots),
      price: entry,
    });
    exposurePositions.push({
      tradeId: t.id,
      symbol: t.asset,
      spec,
      direction: d.direction === "SHORT" ? "SHORT" : "LONG",
      volumeLots: Number(d.volumeLots),
      price: entry,
    });
  }
  if (unresolvableSymbols.size > 0) {
    assumptions.push(
      `No instrument specification for: ${[...unresolvableSymbols].join(", ")} — those positions are excluded from quantitative checks.`,
    );
  }
  if (openPositions.length > 0) {
    assumptions.push(
      "No live market data in Phase 4: remaining stop-loss risk priced at ENTRY prices; unrealized P&L excluded from today's loss where prices are unavailable.",
    );
  }

  // Today's activity in the ACCOUNT timezone.
  const dayStart = startOfDayUtc(now, timeZone);
  const tradesToday = await db.trade.count({
    where: { tradingAccountId, userId, market: "FOREX", openedAt: { gte: dayStart } },
  });
  const closedToday = await db.trade.findMany({
    where: {
      tradingAccountId,
      userId,
      market: "FOREX",
      result: { not: "OPEN" },
      closedAt: { gte: dayStart },
    },
    select: { profitLoss: true, closedAt: true, followedPlan: true },
    orderBy: { closedAt: "asc" },
    take: 100,
  });
  const realizedPnlToday = closedToday.reduce((a, t) => a + Number(t.profitLoss), 0);

  // Accrued commissions/swap on OPEN positions booked today (fee totals).
  const commissionsToday = openTrades.reduce(
    (a, t) => a + Number(t.forexDetail?.commission ?? 0),
    0,
  );
  const swapToday = openTrades.reduce((a, t) => a + Number(t.forexDetail?.swap ?? 0), 0);

  // Account flows since the day boundary (§7 baseline rule).
  const flows = await db.transaction.groupBy({
    by: ["type"],
    where: {
      tradingAccountId,
      occurredAt: { gte: dayStart },
      type: { in: ["DEPOSIT", "WITHDRAWAL"] },
    },
    _sum: { amount: true },
  });
  const depositsToday = Number(flows.find((f) => f.type === "DEPOSIT")?._sum.amount ?? 0);
  const withdrawalsToday = Number(flows.find((f) => f.type === "WITHDRAWAL")?._sum.amount ?? 0);

  // Closed trades (streak) — the tail is what matters.
  const recentClosed = await db.trade.findMany({
    where: { tradingAccountId, userId, market: "FOREX", result: { not: "OPEN" } },
    select: { id: true, profitLoss: true, closedAt: true, openedAt: true, followedPlan: true },
    orderBy: { closedAt: "asc" },
    take: 50,
  });
  const closedTrades: ClosedTradeInput[] = recentClosed.map((t) => ({
    tradeId: t.id,
    profitLoss: Number(t.profitLoss),
    closedAt: t.closedAt ?? t.openedAt,
    followedPlan: t.followedPlan,
  }));

  // Equity snapshot series (drawdown peaks).
  const snapRows = await db.accountEquitySnapshot.findMany({
    where: { tradingAccountId },
    orderBy: { recordedAt: "asc" },
    take: 400,
  });
  const drawdownValueOf = (snap: { equity: Decimal; balance: Decimal }): number =>
    config.drawdownBasis === "BALANCE" ? Number(snap.balance) : Number(snap.equity);
  const snapshots: EquitySnapshotInput[] = snapRows.map((s) => ({
    at: s.recordedAt,
    value: drawdownValueOf(s),
  }));

  // Violation history → cooldown + lockout inputs.
  const lastBlock = await db.forexRiskEvent.findFirst({
    where: { tradingAccountId, decision: "BLOCK" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, severity: true },
  });
  let lockoutUntil: Date | null = null;
  if (
    lastBlock &&
    config.lockoutMinutes !== null &&
    (lastBlock.severity === "CRITICAL" || lastBlock.severity === "HIGH")
  ) {
    lockoutUntil = new Date(lastBlock.createdAt.getTime() + config.lockoutMinutes * 60_000);
    if (lockoutUntil <= now) lockoutUntil = null;
  }

  return {
    accountId: account.id,
    userId,
    accountCurrency: currency,
    timeZone,
    config,
    equity,
    balance,
    accountLeverage: account.leverage,
    openPositions,
    marginPositions,
    exposurePositions,
    tradesToday,
    realizedPnlToday,
    commissionsToday,
    swapToday,
    depositsToday,
    withdrawalsToday,
    closedTrades,
    snapshots,
    lastViolationAt: lastBlock?.createdAt ?? null,
    lastBlockSeverity: lastBlock?.severity ?? null,
    now,
    assumptions,
  };
}

// ─── Budget assembly ─────────────────────────────────────────────────────────

function buildBudget(
  args: {
    currency: string;
    config: ForexRiskProfileConfig;
    equity: number;
    dailyLossRemaining: number | null;
    openRiskRemaining: number | null;
    drawdownRemainingPercent: number | null;
    openPositionCount: number;
    tradesToday: number;
    marginUtilizationPercent: number | null;
  },
  streakActive: boolean,
): ForexRemainingRiskBudget {
  // Per-trade budget mirrors effectivePerTradeBudget (with streak reduction).
  const perTrade = effectivePerTradeBudget(args.config, args.equity, streakActive);
  return {
    currency: args.currency,
    dailyLossRemaining: args.dailyLossRemaining,
    perTradeRiskRemaining: perTrade.amount,
    openRiskRemaining: args.openRiskRemaining,
    drawdownRemainingPercent: args.drawdownRemainingPercent,
    openPositionSlotsRemaining:
      args.config.maxOpenPositions !== null
        ? Math.max(0, args.config.maxOpenPositions - args.openPositionCount)
        : null,
    tradesRemainingToday:
      args.config.maxTradesPerDay !== null
        ? Math.max(0, args.config.maxTradesPerDay - args.tradesToday)
        : null,
    marginUtilizationPercent: args.marginUtilizationPercent,
  };
}

// ─── Event persistence (§13) ────────────────────────────────────────────────

async function persistRiskEvent(
  decision: ForexRiskDecision,
  meta: { userId: string; configVersion: number | null; proposedTradeId?: string | null },
): Promise<void> {
  if (decision.violatedRules.length === 0) return; // clean evaluations are not audited
  const first = decision.violatedRules[0];
  await db.forexRiskEvent.create({
    data: {
      userId: meta.userId,
      tradingAccountId: decision.accountId,
      market: "FOREX",
      category: categoryFor(first.code),
      ruleCode: first.code,
      severity: decision.severity,
      decision: decision.outcome,
      reasonCodes: decision.reasonCodes,
      details: JSON.parse(
        JSON.stringify({
          rules: Object.fromEntries(decision.violatedRules.map((v) => [v.code, v.details ?? {}])),
          assumptions: decision.assumptions,
          remainingRiskBudget: decision.remainingRiskBudget,
        }),
      ),
      configVersion: meta.configVersion,
      proposedTradeId: meta.proposedTradeId ?? null,
    },
  });
}

/** Record an equity snapshot (drawdown series — idempotent per minute). */
export async function recordEquitySnapshot(
  userId: string,
  tradingAccountId: string,
  equity: number,
  balance: number,
  source: string,
): Promise<void> {
  const last = await db.accountEquitySnapshot.findFirst({
    where: { tradingAccountId },
    orderBy: { recordedAt: "desc" },
    select: { recordedAt: true, equity: true, balance: true },
  });
  // Skip when the same values were recorded within the last 60s (noise guard).
  if (
    last &&
    Date.now() - last.recordedAt.getTime() < 60_000 &&
    Number(last.equity) === equity &&
    Number(last.balance) === balance
  ) {
    return;
  }
  await db.accountEquitySnapshot.create({
    data: {
      userId,
      tradingAccountId,
      equity: new Decimal(equity.toFixed(2)),
      balance: new Decimal(balance.toFixed(2)),
      source,
    },
  });
}

// ─── The forex evaluation (core) ─────────────────────────────────────────────

export interface ForexRiskProposalDetail {
  symbol: string;
  direction: "LONG" | "SHORT";
  entryPrice: number | string;
  stopLossPrice?: number | string | null;
  volumeLots: number | string;
  estimatedCostsPerLot?: number | string | null;
}

/**
 * Evaluate a FOREX trade proposal end-to-end. Returns the Phase 4 decision
 * (validated against the forex schema) — the caller maps it onto the shared
 * contract via `toSharedDecision`.
 */
export async function evaluateForexTradeRisk(
  userId: string,
  tradingAccountId: string,
  proposal: ForexRiskProposalDetail,
  opts: { now?: Date; proposedTradeId?: string | null } = {},
): Promise<
  | { ok: true; decision: ForexRiskDecision }
  | { ok: false; code: "ACCOUNT_NOT_FOUND" | "UNKNOWN_SYMBOL"; message: string }
> {
  const now = opts.now ?? new Date();
  const ctx = await loadForexRiskContext(userId, tradingAccountId, { now });
  if (!ctx) {
    return {
      ok: false,
      code: "ACCOUNT_NOT_FOUND",
      message: "Trading account not found or does not belong to you.",
    };
  }
  const evaluationId = randomUUID();
  const evaluatedAt = now.toISOString();

  const spec = await specForSymbol(proposal.symbol);
  if (!spec) {
    return {
      ok: false,
      code: "UNKNOWN_SYMBOL",
      message: `No instrument specification for "${proposal.symbol}" — refusing to evaluate an unknown instrument.`,
    };
  }

  // Rate provider: the Phase 3 static reference table (explicit interface).
  const rateProvider = buildReferenceRateProvider();
  const rateOptions = { now, maxAgeMs: 15 * 60 * 1000 };

  // ── Discipline (needs streakActive for the budget) ─────────────────────────
  let lockoutUntil: Date | null = null;
  if (
    ctx.config.lockoutMinutes !== null &&
    ctx.lastViolationAt !== null &&
    (ctx.lastBlockSeverity === "CRITICAL" || ctx.lastBlockSeverity === "HIGH")
  ) {
    const until = new Date(ctx.lastViolationAt.getTime() + ctx.config.lockoutMinutes * 60_000);
    if (until > now) lockoutUntil = until;
  }
  const discipline = evaluateDiscipline({
    closedTrades: ctx.closedTrades,
    tradesToday: ctx.tradesToday,
    lastViolationAt: ctx.lastViolationAt,
    lockoutUntil,
    now,
    profile: ctx.config,
  });

  // ── Individual trade risk ──────────────────────────────────────────────────
  const tradeRisk = evaluateTradeRiskLimits(
    {
      spec,
      direction: proposal.direction,
      entryPrice: proposal.entryPrice,
      stopLossPrice: proposal.stopLossPrice ?? null,
      volumeLots: proposal.volumeLots,
      estimatedCostsPerLot: proposal.estimatedCostsPerLot ?? null,
    },
    {
      basisValue: ctx.equity,
      accountCurrency: ctx.accountCurrency,
      rateProvider: rateProvider,
      rateOptions,
    },
    ctx.config,
    discipline.streakActive,
  );

  // ── News risk (Phase 8 §8) — decision-support folded in as a rule; the
  // engine stays authoritative, binary logic untouched, settings load once.
  const newsRule = await evaluateNewsRuleForProposal(userId, proposal.symbol, ctx.config, now);

  // ── Open risk ──────────────────────────────────────────────────────────────
  const openRisk = evaluateOpenRisk(ctx.openPositions, {
    config: ctx.config,
    basisValue: ctx.equity,
    accountCurrency: ctx.accountCurrency,
    rateProvider,
    rateOptions,
  });

  // ── Daily loss ─────────────────────────────────────────────────────────────
  const dayStart = startOfDayUtc(now, ctx.timeZone);
  const daySnapshots = ctx.snapshots.filter((s) => s.at >= dayStart);
  const dayStartValue =
    daySnapshots.length > 0
      ? daySnapshots[0].value
      : ctx.config.drawdownBasis === "BALANCE"
        ? ctx.balance
        : ctx.equity;
  if (daySnapshots.length === 0) {
    ctx.assumptions.push(
      "No equity snapshot at the day boundary — the daily baseline uses the CURRENT account value (approximation, disclosed).",
    );
  }
  const dailyLoss = evaluateDailyLoss({
    dayStartValue,
    realizedPnl: ctx.realizedPnlToday,
    unrealizedPnl: 0, // no live prices — disclosed via assumptions
    accruedCosts: 0,
    deposits: ctx.depositsToday,
    withdrawals: ctx.withdrawalsToday,
    now,
    timeZone: ctx.timeZone,
    basis: ctx.config.lossBasis,
    limits: {
      maxDailyLossPercent: ctx.config.maxDailyLossPercent,
      maxDailyLossAmount: ctx.config.maxDailyLossAmount,
      dailyProfitLockPercent: ctx.config.dailyProfitLockPercent,
    },
  });

  // ── Drawdown ───────────────────────────────────────────────────────────────
  const currentValue = ctx.config.drawdownBasis === "BALANCE" ? ctx.balance : ctx.equity;
  const drawdown = evaluateDrawdown([...ctx.snapshots, { at: now, value: currentValue }], {
    config: ctx.config,
    currentValue,
    now,
    timeZone: ctx.timeZone,
  });

  // ── Margin protection ──────────────────────────────────────────────────────
  const margin = evaluateMarginProtection({
    accountLeverage: ctx.accountLeverage,
    equity: ctx.equity,
    accountCurrency: ctx.accountCurrency,
    rateProvider,
    rateOptions,
    positions: ctx.marginPositions,
    proposal: {
      symbol: proposal.symbol,
      spec,
      direction: proposal.direction,
      volumeLots: proposal.volumeLots,
      price: proposal.entryPrice,
    },
    profile: ctx.config,
  });

  // ── Currency exposure ──────────────────────────────────────────────────────
  const exposure = evaluateCurrencyExposure(
    [
      ...ctx.exposurePositions,
      {
        tradeId: "PROPOSED",
        symbol: proposal.symbol,
        spec,
        direction: proposal.direction,
        volumeLots: proposal.volumeLots,
        price: proposal.entryPrice,
      },
    ],
    {
      accountCurrency: ctx.accountCurrency,
      rateProvider,
      rateOptions,
      maxNetCurrencyExposurePercent: ctx.config.maxNetCurrencyExposurePercent,
    },
  );

  // ── Correlation (only with supplied data — none exists in Phase 4) ─────────
  const correlationAssumption =
    "Correlation analysis inactive: no market-data provider is configured (spec §10 — no invented coefficients). The correlation engine activates automatically once a provider supplies return series.";

  // ── Aggregate ──────────────────────────────────────────────────────────────
  const evaluations = [
    ...tradeRisk.evaluations,
    ...openRisk.evaluations,
    ...dailyLoss.evaluations.map((e) => ({
      code: e.code,
      fired: e.fired,
      action: resolveActionFor(ctx.config, e.code),
      message: e.message,
      details: e.details,
    })),
    ...drawdown.evaluations,
    ...margin.evaluations,
    ...exposure.evaluationCodes.map((e) => ({
      code: e.code as "CURRENCY_CONCENTRATION",
      fired: e.fired,
      action: resolveActionFor(ctx.config, "CURRENCY_CONCENTRATION"),
      message: e.details
        ? `Currency concentration: ${e.details.currency} net exposure ${e.details.sharePercent}% of gross (limit ${e.details.limitPercent}%).`
        : "Currency concentration detected.",
      details: e.details,
    })),
    ...discipline.evaluations,
    ...newsRule.evaluations,
  ];

  const drawdownRemaining =
    ctx.config.maxDrawdownPercent !== null && drawdown.account.drawdownPercent !== null
      ? Math.max(0, ctx.config.maxDrawdownPercent - drawdown.account.drawdownPercent)
      : null;

  const budget = buildBudget(
    {
      currency: ctx.accountCurrency,
      config: ctx.config,
      equity: ctx.equity,
      dailyLossRemaining: dailyLoss.dailyLossRemaining,
      openRiskRemaining: openRisk.remainingOpenRisk,
      drawdownRemainingPercent: drawdownRemaining,
      openPositionCount: ctx.openPositions.length,
      tradesToday: ctx.tradesToday,
      marginUtilizationPercent: margin.marginUtilizationPercent,
    },
    discipline.streakActive,
  );

  const decision = finalizeForexDecision(
    aggregateDecision(evaluations, {
      evaluationId,
      accountId: ctx.accountId,
      currency: ctx.accountCurrency,
      evaluatedAt,
      budget,
      assumptions: [
        ...ctx.assumptions,
        ...tradeRisk.assumptions,
        ...openRisk.assumptions,
        ...dailyLoss.assumptions,
        ...drawdown.assumptions,
        ...margin.assumptions,
        ...margin.uncertainties,
        ...exposure.assumptions,
        ...discipline.assumptions,
        ...newsRule.assumptions,
        correlationAssumption,
      ],
    }),
  );

  // ── Persist audit trail + equity snapshot ──────────────────────────────────
  await persistRiskEvent(decision, {
    userId,
    configVersion: ctx.config.version,
    proposedTradeId: opts.proposedTradeId ?? null,
  });
  await recordEquitySnapshot(userId, ctx.accountId, ctx.equity, ctx.balance, "RISK_EVALUATION");

  return { ok: true, decision };
}

function resolveActionFor(
  config: ForexRiskProfileConfig,
  code: Parameters<typeof resolveRuleAction>[1],
): "WARN" | "BLOCK" {
  return resolveRuleAction(config, code).action;
}

/** Map the Phase 4 decision onto the Phase 2 shared contract shape. */
export function toSharedDecision(d: ForexRiskDecision): {
  allowed: boolean;
  severity: "OK" | "WARN" | "BLOCK";
  reasonCodes: string[];
  warnings: { code: string; message: string }[];
  violatedRules: { code: string; severity: "WARN" | "BLOCK"; message: string }[];
  recommendedAction: string;
  remainingRiskBudget: Record<string, unknown>;
  evaluatedAt: string;
} {
  return {
    allowed: d.allowed,
    severity: d.legacySeverity,
    reasonCodes: d.reasonCodes,
    warnings: d.warnings.map((w) => ({ code: w.code, message: w.message })),
    violatedRules: d.violatedRules.map((v) => ({
      code: v.code,
      severity: v.action,
      message: v.message,
    })),
    recommendedAction: d.recommendedAction,
    remainingRiskBudget: {
      currency: d.remainingRiskBudget.currency,
      dailyLossRemaining: d.remainingRiskBudget.dailyLossRemaining?.toFixed(2) ?? null,
      tradesRemaining: d.remainingRiskBudget.tradesRemainingToday,
      openSlotsRemaining: d.remainingRiskBudget.openPositionSlotsRemaining,
      lossStreakRemaining: null,
      riskPerTradeLimit: d.remainingRiskBudget.perTradeRiskRemaining?.toFixed(2) ?? null,
    },
    evaluatedAt: d.evaluatedAt,
  };
}

// ─── Risk overview (dashboard) ───────────────────────────────────────────────

export interface ForexRiskOverview {
  accountId: string;
  currency: string;
  equity: number;
  balance: number;
  dailyPnl: number;
  dailyLossRemaining: number | null;
  dailyLossUsedPercent: number | null;
  totalOpenRisk: number | null;
  totalOpenRiskPercent: number | null;
  openPositionCount: number;
  usedMargin: number | null;
  freeMargin: number | null;
  marginUtilizationPercent: number | null;
  currentDrawdownPercent: number | null;
  maxHistoricalDrawdownPercent: number | null;
  consecutiveLosses: number;
  tradesToday: number;
  exposure: ReturnType<typeof evaluateCurrencyExposure> | null;
  drawdownDetail: Pick<
    ReturnType<typeof evaluateDrawdown>,
    "daily" | "weekly" | "monthly" | "account"
  > | null;
  positions: ReturnType<typeof evaluateOpenRisk>["positions"] | null;
  missingStopLossTradeIds: string[];
  recentEvents: {
    id: string;
    category: string;
    ruleCode: string;
    severity: string;
    decision: string;
    createdAt: Date;
  }[];
  config: ForexRiskProfileConfig;
  assumptions: string[];
}

/** Dashboard payload for the Forex Risk Center (§14). */
export async function getForexRiskOverview(
  userId: string,
  tradingAccountId: string,
  opts: { now?: Date } = {},
): Promise<ForexRiskOverview | null> {
  const now = opts.now ?? new Date();
  const ctx = await loadForexRiskContext(userId, tradingAccountId, { now });
  if (!ctx) return null;

  const rateProvider = buildReferenceRateProvider();
  const rateOptions = { now, maxAgeMs: 15 * 60 * 1000 };

  const openRisk = evaluateOpenRisk(ctx.openPositions, {
    config: ctx.config,
    basisValue: ctx.equity,
    accountCurrency: ctx.accountCurrency,
    rateProvider,
    rateOptions,
  });
  const margin = evaluateMarginProtection({
    accountLeverage: ctx.accountLeverage,
    equity: ctx.equity,
    accountCurrency: ctx.accountCurrency,
    rateProvider,
    rateOptions,
    positions: ctx.marginPositions,
    proposal: null,
    profile: ctx.config,
  });
  const dayStart = startOfDayUtc(now, ctx.timeZone);
  const daySnapshots = ctx.snapshots.filter((s) => s.at >= dayStart);
  const dayStartValue = daySnapshots.length > 0 ? daySnapshots[0].value : ctx.equity;
  const dailyLoss = evaluateDailyLoss({
    dayStartValue,
    realizedPnl: ctx.realizedPnlToday,
    unrealizedPnl: 0,
    accruedCosts: 0,
    deposits: ctx.depositsToday,
    withdrawals: ctx.withdrawalsToday,
    now,
    timeZone: ctx.timeZone,
    basis: ctx.config.lossBasis,
    limits: {
      maxDailyLossPercent: ctx.config.maxDailyLossPercent,
      maxDailyLossAmount: ctx.config.maxDailyLossAmount,
      dailyProfitLockPercent: ctx.config.dailyProfitLockPercent,
    },
  });
  const currentValue = ctx.config.drawdownBasis === "BALANCE" ? ctx.balance : ctx.equity;
  const drawdown = evaluateDrawdown([...ctx.snapshots, { at: now, value: currentValue }], {
    config: ctx.config,
    currentValue,
    now,
    timeZone: ctx.timeZone,
  });
  const exposure = evaluateCurrencyExposure(ctx.exposurePositions, {
    accountCurrency: ctx.accountCurrency,
    rateProvider,
    rateOptions,
    maxNetCurrencyExposurePercent: ctx.config.maxNetCurrencyExposurePercent,
  });
  const discipline = evaluateDiscipline({
    closedTrades: ctx.closedTrades,
    tradesToday: ctx.tradesToday,
    lastViolationAt: ctx.lastViolationAt,
    lockoutUntil: null,
    now,
    profile: ctx.config,
  });

  const events = await db.forexRiskEvent.findMany({
    where: { tradingAccountId: ctx.accountId, userId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      category: true,
      ruleCode: true,
      severity: true,
      decision: true,
      createdAt: true,
    },
  });

  return {
    accountId: ctx.accountId,
    currency: ctx.accountCurrency,
    equity: ctx.equity,
    balance: ctx.balance,
    dailyPnl: dailyLoss.dayPnl,
    dailyLossRemaining: dailyLoss.dailyLossRemaining,
    dailyLossUsedPercent: dailyLoss.dayLossPercent,
    totalOpenRisk: openRisk.totalOpenRisk,
    totalOpenRiskPercent: openRisk.totalOpenRiskPercent,
    openPositionCount: ctx.openPositions.length,
    usedMargin: margin.usedMargin,
    freeMargin: margin.freeMargin,
    marginUtilizationPercent: margin.marginUtilizationPercent,
    currentDrawdownPercent: drawdown.account.drawdownPercent,
    maxHistoricalDrawdownPercent: drawdown.maxHistoricalDrawdownPercent,
    consecutiveLosses: discipline.consecutiveLosses,
    tradesToday: ctx.tradesToday,
    exposure,
    drawdownDetail: {
      daily: drawdown.daily,
      weekly: drawdown.weekly,
      monthly: drawdown.monthly,
      account: drawdown.account,
    },
    positions: openRisk.positions,
    missingStopLossTradeIds: openRisk.missingStopLossTradeIds,
    recentEvents: events,
    config: ctx.config,
    assumptions: [
      ...ctx.assumptions,
      ...openRisk.assumptions,
      ...margin.assumptions,
      ...margin.uncertainties,
      ...dailyLoss.assumptions,
      ...drawdown.assumptions,
      ...exposure.assumptions,
    ],
  };
}

// ─── Configuration updates (§4/§15: validated + audited) ─────────────────────

export interface SaveProfileResult {
  ok: boolean;
  message: string;
  version?: number;
}

/** Validate + persist the per-account forex risk profile (audited). */
export async function saveForexRiskProfile(
  userId: string,
  tradingAccountId: string,
  input: Record<string, unknown>,
): Promise<SaveProfileResult> {
  // Ownership first.
  const account = await db.tradingAccount.findFirst({
    where: { id: tradingAccountId, userId },
    select: { id: true },
  });
  if (!account) return { ok: false, message: "Account not found or does not belong to you." };

  let config;
  try {
    config = parseForexRiskProfile(input as never);
  } catch (e) {
    const issues = (e as { issues?: { path: string; message: string }[] }).issues ?? [];
    return {
      ok: false,
      message: `Invalid risk configuration: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
    };
  }

  const existing = await db.forexRiskProfile.findUnique({ where: { tradingAccountId } });
  const version = (existing?.version ?? 0) + 1;
  const data = {
    userId,
    tradingAccountId,
    maxRiskPerTradePercent: config.maxRiskPerTradePercent,
    maxFixedCashRisk: config.maxFixedCashRisk,
    maxLots: config.maxLots,
    minStopLossPips: config.minStopLossPips,
    requireStopLoss: config.requireStopLoss,
    maxDailyLossPercent: config.maxDailyLossPercent,
    maxDailyLossAmount: config.maxDailyLossAmount,
    maxTradesPerDay: config.maxTradesPerDay,
    maxConsecutiveLosses: config.maxConsecutiveLosses,
    dailyProfitLockPercent: config.dailyProfitLockPercent,
    dailyLossBasis: config.lossBasis,
    maxTotalOpenRiskPercent: config.maxTotalOpenRiskPercent,
    maxTotalOpenRiskAmount: config.maxTotalOpenRiskAmount,
    maxOpenPositions: config.maxOpenPositions,
    maxAggregateExposure: config.maxAggregateExposure,
    maxMarginUtilizationPercent: config.maxMarginUtilizationPercent,
    minFreeMargin: config.minFreeMargin,
    maxDailyDrawdownPercent: config.maxDailyDrawdownPercent,
    maxWeeklyDrawdownPercent: config.maxWeeklyDrawdownPercent,
    maxMonthlyDrawdownPercent: config.maxMonthlyDrawdownPercent,
    maxDrawdownPercent: config.maxDrawdownPercent,
    drawdownBasis: config.drawdownBasis,
    maxNetCurrencyExposurePercent: config.maxNetCurrencyExposurePercent,
    correlationThreshold: config.correlationThreshold,
    missingStopLossPolicy: config.missingStopLossPolicy,
    cooldownMinutes: config.cooldownMinutes,
    lockoutMinutes: config.lockoutMinutes,
    lossStreakRiskReductionPercent: config.lossStreakRiskReductionPercent,
    ruleOverrides: config.ruleOverrides,
    version,
  };
  await db.forexRiskProfile.upsert({
    where: { tradingAccountId },
    create: data,
    update: { ...data, userId, tradingAccountId },
  });

  // Audit the configuration change (§15).
  await db.auditLog.create({
    data: {
      userId,
      action: "FOREX_RISK_PROFILE_UPDATE",
      entity: "ForexRiskProfile",
      entityId: tradingAccountId,
      meta: { version, config: JSON.parse(JSON.stringify(config)) },
    },
  });

  return { ok: true, message: "Risk profile saved.", version };
}

// Re-exports for the unified dispatcher.
export {
  buildReferenceRateProvider as forexRateProvider,
  createStaticRateProvider as forexStaticRateProvider,
};
export type { StaticRateInput, ForexRiskDecision };
