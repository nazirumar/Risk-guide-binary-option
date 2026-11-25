/**
 * Phase 7 — Planner server orchestration (ownership-scoped).
 *
 * Every function takes the userId from requireUser() and scopes queries by
 * it (rule #3 — never from form data). The workspace/dashboard assemble real
 * account values only (no fake numbers); plans are validated SERVER-SIDE
 * through the Phase 4 engine (evaluateForexTradeRisk) — the frontend is
 * never the authority for risk approval (spec §5/§16).
 */
import { db } from "@/lib/db";
import Decimal from "decimal.js";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import { evaluateForexTradeRisk, loadForexRiskContext } from "@/server/lib/risk/forex-engine";
import { evaluateOpenRisk } from "@/lib/forex-risk/open-risk";
import { evaluateDailyLoss, startOfDayUtc } from "@/lib/forex-risk/daily-loss";
import { evaluateMarginProtection } from "@/lib/forex-risk/margin-protection";
import { resolveSpecForSymbol } from "@/server/actions/forex-journal";
import { freshnessReport, type FreshnessReport } from "@/server/lib/mt5/freshness";
import {
  DEFAULT_CHECKLIST_ITEMS,
  calculatePlannerBundle,
  rankPlanPositionMatches,
  checklistCompletion,
  type PlannerCalcResult,
  type TradePlanStatus,
  type ChecklistResultSnapshot,
} from "@/lib/forex-planner";
import type { ForexRiskDecision } from "@/lib/forex-risk";

// ─── Accounts + workspace ─────────────────────────────────────────────────────

export interface PlannerAccountView {
  id: string;
  name: string;
  broker: string;
  currency: string;
  balance: number;
  equity: number;
  leverage: number | null;
  market: string | null;
}

/** FOREX accounts for the selector (§3) — ownership-scoped, unarchived. */
export async function listForexAccounts(userId: string): Promise<PlannerAccountView[]> {
  const rows = await db.tradingAccount.findMany({
    where: { userId, market: "FOREX", isArchived: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      broker: true,
      currency: true,
      marginCurrency: true,
      currentBalance: true,
      equity: true,
      leverage: true,
      market: true,
    },
  });
  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    broker: a.broker,
    currency: (a.marginCurrency ?? a.currency).toUpperCase(),
    balance: Number(a.currentBalance),
    equity: a.equity != null ? Number(a.equity) : Number(a.currentBalance),
    leverage: a.leverage,
    market: a.market,
  }));
}

export interface PlannerInstrumentView {
  symbol: string;
  displayName: string;
  base: string;
  quote: string;
  brokerSymbols: string[];
}

/** Tradeable forex instruments (DB rows with a spec; falls back to nothing). */
export async function listForexInstruments(userId: string): Promise<PlannerInstrumentView[]> {
  const [instruments, brokerMaps] = await Promise.all([
    db.instrument.findMany({
      where: { isActive: true },
      orderBy: [{ isMajor: "desc" }, { symbol: "asc" }],
      select: { symbol: true, base: true, quote: true },
    }),
    db.brokerInstrumentMap.findMany({
      where: { instrumentId: { not: null } },
      select: { brokerSymbol: true, instrumentId: true },
      take: 500,
    }),
  ]);
  const brokerByInstrument = new Map<string, string[]>();
  for (const m of brokerMaps) {
    if (!m.instrumentId) continue;
    const list = brokerByInstrument.get(m.instrumentId) ?? [];
    list.push(m.brokerSymbol);
    brokerByInstrument.set(m.instrumentId, list);
  }
  return instruments.map((i) => ({
    symbol: i.symbol,
    displayName: `${i.base}/${i.quote}`,
    base: i.base,
    quote: i.quote,
    brokerSymbols: brokerByInstrument.get(i.symbol) ?? [],
  }));
}

// ─── Quotes (§10): LIVE / CACHED / MANUAL / STALE indicators ─────────────────

export interface PlannerQuoteView {
  symbol: string;
  source: "LIVE_MT5" | "CACHED" | "STALE" | "MANUAL";
  bid: number | null;
  ask: number | null;
  spread: number | null;
  timestamp: string | null;
  freshness: FreshnessReport;
  /** Never a fabricated price — the UI asks the trader to enter one. */
  manualHint: string | null;
}

/**
 * The freshest quote for a symbol across the user's MT5 connections.
 * STALE data is returned but flagged — the UI shows the age, the risk engine
 * still evaluates on the PLAN's prices (which the trader owns).
 */
export async function getQuoteForSymbol(
  userId: string,
  symbol: string,
  now: Date = new Date(),
): Promise<PlannerQuoteView | null> {
  const normalized = symbol.replace(/[\s/\-_.]/g, "").toUpperCase();
  const quote = await db.mt5Quote.findFirst({
    where: { userId, symbol: { in: [normalized, symbol, symbol.toUpperCase()] } },
    orderBy: { updatedAt: "desc" },
    select: {
      symbol: true,
      symbolRaw: true,
      bid: true,
      ask: true,
      spreadPips: true,
      updatedAt: true,
      tickTime: true,
    },
  });
  if (!quote) {
    return {
      symbol: normalized,
      source: "MANUAL",
      bid: null,
      ask: null,
      spread: null,
      timestamp: null,
      freshness: freshnessReport(null, now),
      manualHint: "No MT5 quote for this symbol — enter prices manually; they are marked MANUAL.",
    };
  }
  const freshness = freshnessReport(quote.updatedAt, now);
  const source: PlannerQuoteView["source"] =
    freshness.freshness === "LIVE"
      ? "LIVE_MT5"
      : freshness.freshness === "RECENT"
        ? "CACHED"
        : "STALE";
  return {
    symbol: quote.symbol,
    source,
    bid: quote.bid != null ? Number(quote.bid) : null,
    ask: quote.ask != null ? Number(quote.ask) : null,
    spread: quote.spreadPips,
    timestamp: (quote.tickTime ?? quote.updatedAt).toISOString(),
    freshness,
    manualHint:
      source === "STALE"
        ? "Quote is STALE — shown for reference only; refresh MT5 sync or enter prices manually."
        : null,
  };
}

// ─── Risk summary (§14) ───────────────────────────────────────────────────────

export interface PlannerRiskSummary {
  currency: string;
  equity: number;
  balance: number;
  dailyLossRemaining: number | null;
  dailyLossUsedPercent: number | null;
  openRisk: number | null;
  openRiskPercent: number | null;
  freeMargin: number | null;
  marginUtilizationPercent: number | null;
  openPositionCount: number;
  plannedOpenRisk: number;
  plannedOpenRiskCount: number;
  assumptions: string[];
}

/**
 * The dashboard risk block (§14): REAL account risk from the Phase 4
 * overview (daily loss remaining, open risk, margin) + the planned risk of
 * the user's READY/ACTIVE plans for the account.
 */
export async function getPlannerRiskSummary(
  userId: string,
  accountId: string,
  now: Date = new Date(),
): Promise<PlannerRiskSummary | null> {
  const ctx = await loadForexRiskContext(userId, accountId, { now });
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

  // Planned risk of READY/ACTIVE plans (blocked/draft plans don't claim budget).
  const plans = await db.tradePlan.findMany({
    where: { userId, tradingAccountId: accountId, status: { in: ["READY", "ACTIVE"] } },
    select: { riskAmount: true },
  });
  const plannedOpenRisk = plans.reduce((a, p) => a + Number(p.riskAmount ?? 0), 0);

  const equityNum = ctx.equity;
  const openRiskPercent =
    openRisk.totalOpenRisk != null && equityNum > 0
      ? (openRisk.totalOpenRisk / equityNum) * 100
      : null;

  // Daily loss remaining from the SAME daily-loss engine the Risk Center uses.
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

  return {
    currency: ctx.accountCurrency,
    equity: equityNum,
    balance: ctx.balance,
    dailyLossRemaining: dailyLoss.dailyLossRemaining,
    dailyLossUsedPercent: dailyLoss.dayLossPercent,
    openRisk: openRisk.totalOpenRisk,
    openRiskPercent,
    freeMargin: margin.freeMargin,
    marginUtilizationPercent: margin.marginUtilizationPercent,
    openPositionCount: ctx.openPositions.length,
    plannedOpenRisk,
    plannedOpenRiskCount: plans.length,
    assumptions: [...openRisk.assumptions, ...margin.assumptions, ...dailyLoss.assumptions],
  };
}

// ─── Checklist templates (§7) ────────────────────────────────────────────────

/** The user's default checklist, created from the DEFAULT vocabulary on first use. */
export async function ensureDefaultChecklistTemplate(userId: string) {
  const existing = await db.checklistTemplate.findFirst({
    where: { userId, isDefault: true },
    include: { items: { orderBy: { sortOrder: "asc" } } },
  });
  if (existing) return existing;
  const created = await db.checklistTemplate.create({
    data: { userId, name: "My pre-trade checklist", isDefault: true },
  });
  await db.checklistItem.createMany({
    data: DEFAULT_CHECKLIST_ITEMS.map((item, i) => ({
      templateId: created.id,
      category: item.category,
      label: item.label,
      enabled: true,
      sortOrder: i,
    })),
  });
  return db.checklistTemplate.findUnique({
    where: { id: created.id },
    include: { items: { orderBy: { sortOrder: "asc" } } },
  });
}

export interface ChecklistTemplateView {
  id: string;
  name: string;
  strategyId: string | null;
  isDefault: boolean;
  items: { id: string; category: string; label: string; enabled: boolean; sortOrder: number }[];
}

export async function listChecklistTemplates(userId: string): Promise<ChecklistTemplateView[]> {
  await ensureDefaultChecklistTemplate(userId);
  const templates = await db.checklistTemplate.findMany({
    where: { userId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    include: { items: { orderBy: { sortOrder: "asc" } } },
  });
  return templates.map((t) => ({
    id: t.id,
    name: t.name,
    strategyId: t.strategyId,
    isDefault: t.isDefault,
    items: t.items.map((i) => ({
      id: i.id,
      category: i.category,
      label: i.label,
      enabled: i.enabled,
      sortOrder: i.sortOrder,
    })),
  }));
}

// ─── Plan validation (§5) — SERVER-SIDE authority ────────────────────────────

export interface PlanValidationOutcome {
  ok: boolean;
  code?: "ACCOUNT_NOT_FOUND" | "UNKNOWN_SYMBOL" | "PLAN_NOT_FOUND";
  message?: string;
  decision?: ForexRiskDecision;
}

/**
 * Run the Phase 4 engine on a saved plan's proposal and store the decision
 * snapshot on the plan. Does NOT change status — the action layer does that
 * with lifecycle rules + history. Never trust a client-provided decision.
 */
export async function validateTradePlan(
  userId: string,
  planId: string,
  now: Date = new Date(),
): Promise<PlanValidationOutcome> {
  const plan = await db.tradePlan.findFirst({
    where: { id: planId, userId },
    select: {
      id: true,
      tradingAccountId: true,
      symbol: true,
      direction: true,
      plannedEntry: true,
      stopLoss: true,
      plannedVolume: true,
    },
  });
  if (!plan) return { ok: false, code: "PLAN_NOT_FOUND", message: "Trade plan not found." };

  const result = await evaluateForexTradeRisk(
    userId,
    plan.tradingAccountId,
    {
      symbol: plan.symbol,
      direction: plan.direction === "SELL" ? "SHORT" : "LONG",
      entryPrice: plan.plannedEntry.toString(),
      stopLossPrice: plan.stopLoss?.toString() ?? null,
      volumeLots: plan.plannedVolume?.toString() ?? "1",
      estimatedCostsPerLot: null,
    },
    { now },
  );
  if (!result.ok) return result;

  await db.tradePlan.update({
    where: { id: plan.id },
    data: {
      riskDecision: JSON.parse(JSON.stringify(result.decision)),
      riskEvaluatedAt: now,
    },
  });
  return { ok: true, decision: result.decision };
}

// ─── Calculation snapshot (§4) ───────────────────────────────────────────────

export interface PlanCalcSnapshotInput {
  symbol: string;
  direction: "BUY" | "SELL";
  plannedEntry: string | number;
  stopLoss: string | number | null;
  targets: { level: number; price: string | number; partialPercent?: string | number | null }[];
  plannedVolume: string | number | null;
  riskBasis: string;
  riskPercentage: string | number | null;
  fixedCashRisk: string | number | null;
}

/**
 * Compute + persist the plan's calculation snapshot with the VERIFIED Phase 3
 * engines (no duplicated formulas). Returns the bundle for the caller to store.
 */
export async function computePlanCalcSnapshot(
  userId: string,
  accountId: string,
  input: PlanCalcSnapshotInput,
  now: Date = new Date(),
): Promise<
  | { ok: true; calc: PlannerCalcResult }
  | { ok: false; code: "ACCOUNT_NOT_FOUND" | "UNKNOWN_SYMBOL"; message: string }
> {
  const account = await db.tradingAccount.findFirst({
    where: { id: accountId, userId },
    select: {
      currency: true,
      marginCurrency: true,
      currentBalance: true,
      equity: true,
      leverage: true,
    },
  });
  if (!account) return { ok: false, code: "ACCOUNT_NOT_FOUND", message: "Account not found." };
  const spec = await resolveSpecForSymbol(input.symbol);
  if (!spec)
    return {
      ok: false,
      code: "UNKNOWN_SYMBOL",
      message: `No instrument specification for "${input.symbol}".`,
    };

  const currency = (account.marginCurrency ?? account.currency).toUpperCase();
  const equity = account.equity != null ? Number(account.equity) : Number(account.currentBalance);
  const basis = input.riskBasis === "BALANCE" ? Number(account.currentBalance) : equity;

  const calc = calculatePlannerBundle({
    spec,
    direction: input.direction,
    entryPrice: input.plannedEntry,
    stopLossPrice: input.stopLoss,
    targets: input.targets,
    volumeLots: input.plannedVolume,
    riskBasis: input.riskBasis === "BALANCE" ? "BALANCE" : "EQUITY",
    basisValue: basis,
    riskPercentage: input.riskPercentage,
    fixedCashRisk: input.fixedCashRisk,
    accountCurrency: currency,
    rateProvider: buildReferenceRateProvider(),
    rateOptions: { now, maxAgeMs: 15 * 60 * 1000 },
    leverage: account.leverage,
    estimatedCostsPerLot: null,
  });
  return { ok: true, calc };
}

/** Decimal columns the plan row stores from a calc bundle (§11). */
export function calcSnapshotColumns(calc: PlannerCalcResult) {
  return {
    riskAmount: calc.estimatedActualRisk != null ? toDec2(calc.estimatedActualRisk) : null,
    riskPercent:
      calc.estimatedActualRiskPercent != null ? toDec4(calc.estimatedActualRiskPercent) : null,
    plannedRR: calc.blendedRR != null ? toDec4(calc.blendedRR) : null,
    pipValuePerLot:
      calc.pipValuePerLot != null ? new Decimal(calc.pipValuePerLot.toFixed(8)) : null,
    stopLossPips:
      calc.stopLossDistancePips != null ? new Decimal(calc.stopLossDistancePips.toFixed(2)) : null,
    notionalExposure:
      calc.notionalExposureQuote != null
        ? new Decimal(calc.notionalExposureQuote.toFixed(2))
        : null,
    marginEstimate:
      calc.marginEstimate != null ? new Decimal(calc.marginEstimate.toFixed(2)) : null,
  };
}

function toDec2(d: Decimal): Decimal {
  return new Decimal(d.toFixed(2));
}
function toDec4(d: Decimal): Decimal {
  return new Decimal(d.toFixed(4));
}

// ─── Expiry sweep (§6) ───────────────────────────────────────────────────────

/**
 * Move EXPIRABLE plans whose expiresAt passed into EXPIRED (+ history).
 * Idempotent; returns how many plans expired in this sweep.
 */
export async function expireStalePlans(userId: string, now: Date = new Date()): Promise<number> {
  const stale = await db.tradePlan.findMany({
    where: {
      userId,
      status: { in: ["DRAFT", "BLOCKED", "READY", "ACTIVE"] },
      expiresAt: { lt: now },
    },
    select: { id: true, status: true },
  });
  for (const plan of stale) {
    await db.$transaction([
      db.tradePlan.update({
        where: { id: plan.id },
        data: {
          status: "EXPIRED",
          statusReason: `Expiration time reached (${now.toISOString()}).`,
        },
      }),
      db.tradePlanStatusHistory.create({
        data: {
          planId: plan.id,
          userId,
          fromStatus: plan.status as TradePlanStatus,
          toStatus: "EXPIRED",
          reason: "Automatic expiration sweep",
        },
      }),
    ]);
  }
  return stale.length;
}

// ─── Dashboard (§14) ─────────────────────────────────────────────────────────

export interface PlanListItemView {
  id: string;
  symbol: string;
  direction: string;
  status: string;
  plannedEntry: number;
  stopLoss: number | null;
  riskAmount: number | null;
  riskPercent: number | null;
  plannedRR: number | null;
  plannedVolume: number | null;
  statusReason: string | null;
  checklistPercent: number | null;
  riskOutcome: string | null;
  expiresAt: string | null;
  plannedEntryTime: string | null;
  createdAt: string;
  updatedAt: string;
  strategyId: string | null;
  setupLabel: string | null;
  journalTradeId: string | null;
  executedAt: string | null;
  actualEntry: number | null;
  actualVolume: number | null;
}

function planToListItem(p: {
  id: string;
  symbol: string;
  direction: string;
  status: string;
  plannedEntry: Decimal;
  stopLoss: Decimal | null;
  riskAmount: Decimal | null;
  riskPercent: Decimal | null;
  plannedRR: Decimal | null;
  plannedVolume: Decimal | null;
  statusReason: string | null;
  checklistResults: unknown;
  riskDecision: unknown;
  expiresAt: Date | null;
  plannedEntryTime: Date | null;
  createdAt: Date;
  updatedAt: Date;
  strategyId: string | null;
  setupLabel: string | null;
  journalTradeId: string | null;
  executedAt: Date | null;
  actualEntry: Decimal | null;
  actualVolume: Decimal | null;
}): PlanListItemView {
  const checklist = Array.isArray(p.checklistResults)
    ? checklistCompletion(p.checklistResults as unknown as ChecklistResultSnapshot[])
    : null;
  const decision = (p.riskDecision as { outcome?: string } | null) ?? null;
  return {
    id: p.id,
    symbol: p.symbol,
    direction: p.direction,
    status: p.status,
    plannedEntry: Number(p.plannedEntry),
    stopLoss: p.stopLoss != null ? Number(p.stopLoss) : null,
    riskAmount: p.riskAmount != null ? Number(p.riskAmount) : null,
    riskPercent: p.riskPercent != null ? Number(p.riskPercent) : null,
    plannedRR: p.plannedRR != null ? Number(p.plannedRR) : null,
    plannedVolume: p.plannedVolume != null ? Number(p.plannedVolume) : null,
    statusReason: p.statusReason,
    checklistPercent: checklist?.percent ?? null,
    riskOutcome: decision?.outcome ?? null,
    expiresAt: p.expiresAt?.toISOString() ?? null,
    plannedEntryTime: p.plannedEntryTime?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    strategyId: p.strategyId,
    setupLabel: p.setupLabel,
    journalTradeId: p.journalTradeId,
    executedAt: p.executedAt?.toISOString() ?? null,
    actualEntry: p.actualEntry != null ? Number(p.actualEntry) : null,
    actualVolume: p.actualVolume != null ? Number(p.actualVolume) : null,
  };
}

export interface PlannerDashboard {
  accountId: string | null;
  currency: string;
  todayPlans: PlanListItemView[];
  counts: Record<TradePlanStatus, number>;
  risk: PlannerRiskSummary | null;
  history: PlanListItemView[];
  planQuality: {
    missingFieldsPlans: string[];
    unvalidatedPlans: string[];
    incompleteChecklists: string[];
    poorRRPlans: string[];
  };
}

/** Today = plans created/updated today (user TZ handled client-side for display). */
export async function getPlanDashboard(
  userId: string,
  accountId: string | null,
  now: Date = new Date(),
): Promise<PlannerDashboard> {
  await expireStalePlans(userId, now);
  const scoped = accountId ? { tradingAccountId: accountId } : { userId };
  const plans = await db.tradePlan.findMany({
    where: { userId, ...(accountId ? { tradingAccountId: accountId } : {}) },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });

  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  dayStart.setUTCDate(dayStart.getUTCDate() - 1); // generous window: last 24h + today
  const isToday = (p: (typeof plans)[number]) => p.updatedAt >= dayStart || p.createdAt >= dayStart;

  const todayPlans = plans.filter(isToday).map(planToListItem);
  const counts = Object.fromEntries(
    [
      "DRAFT",
      "READY",
      "BLOCKED",
      "ACTIVE",
      "EXECUTED",
      "MISSED",
      "CANCELLED",
      "EXPIRED",
      "REVIEWED",
    ].map((s) => [s, plans.filter((p) => p.status === s).length]),
  ) as Record<TradePlanStatus, number>;

  const history = plans.slice(0, 20).map(planToListItem);

  const risk = accountId ? await getPlannerRiskSummary(userId, accountId, now) : null;

  // Plan quality (§14): missing fields / validation / checklist / RR.
  const missingFieldsPlans = plans
    .filter(
      (p) =>
        ["DRAFT", "READY", "BLOCKED"].includes(p.status) &&
        (p.stopLoss == null ||
          (p.riskPercentage == null && p.fixedCashRisk == null && p.plannedVolume == null)),
    )
    .slice(0, 10)
    .map((p) => `${p.symbol} (${p.status})`);
  const unvalidatedPlans = plans
    .filter((p) => ["READY", "ACTIVE"].includes(p.status) && p.riskDecision == null)
    .slice(0, 10)
    .map((p) => `${p.symbol} (${p.status})`);
  const incompleteChecklists = plans
    .filter((p) => {
      if (!["READY", "ACTIVE"].includes(p.status)) return false;
      const c = Array.isArray(p.checklistResults)
        ? checklistCompletion(p.checklistResults as unknown as ChecklistResultSnapshot[])
        : null;
      return c === null || !c.complete;
    })
    .slice(0, 10)
    .map((p) => `${p.symbol} (${p.status})`);
  const poorRRPlans = plans
    .filter(
      (p) =>
        ["DRAFT", "READY", "ACTIVE"].includes(p.status) &&
        p.plannedRR != null &&
        Number(p.plannedRR) < 1,
    )
    .slice(0, 10)
    .map((p) => `${p.symbol} — R:R ${Number(p.plannedRR).toFixed(2)}`);

  const account = accountId
    ? await db.tradingAccount.findFirst({
        where: { id: accountId, userId },
        select: { marginCurrency: true, currency: true },
      })
    : null;

  return {
    accountId,
    currency: (account?.marginCurrency ?? account?.currency ?? "USD").toUpperCase(),
    todayPlans,
    counts,
    risk,
    history,
    planQuality: {
      missingFieldsPlans,
      unvalidatedPlans,
      incompleteChecklists,
      poorRRPlans,
    },
  };
}

// ─── MT5 match candidates (§12) ──────────────────────────────────────────────

export interface PlanMatchCandidateView {
  positionId: string;
  ticket: string;
  symbol: string;
  direction: string;
  volumeLots: number;
  entryPrice: number;
  openTime: string;
  score: number;
  strength: string;
  matched: string[];
  mismatches: string[];
}

/**
 * Candidate MT5 positions for a plan's execution match, ranked by the pure
 * matcher. REVIEWABLE ONLY — nothing links automatically.
 */
export async function listPlanMatchCandidates(
  userId: string,
  planId: string,
): Promise<{ ok: boolean; message?: string; candidates?: PlanMatchCandidateView[] }> {
  const plan = await db.tradePlan.findFirst({
    where: { id: planId, userId },
    select: {
      id: true,
      symbol: true,
      direction: true,
      plannedEntry: true,
      plannedVolume: true,
      plannedEntryTime: true,
      executedAt: true,
      actualEntry: true,
      actualVolume: true,
      matchedMt5PositionId: true,
      journalTradeId: true,
      status: true,
    },
  });
  if (!plan) return { ok: false, message: "Trade plan not found." };

  const positions = await db.mt5Position.findMany({
    where: { userId, status: { in: ["OPEN", "STALE", "CLOSED"] } },
    orderBy: { openTime: "desc" },
    take: 200,
    select: {
      id: true,
      ticket: true,
      symbol: true,
      direction: true,
      volumeLots: true,
      entryPrice: true,
      openTime: true,
    },
  });

  const suggestions = rankPlanPositionMatches(
    {
      symbol: plan.symbol,
      direction: plan.direction === "SELL" ? "SELL" : "BUY",
      // §12: match on ACTUAL execution values when recorded, planned otherwise.
      plannedEntry: plan.actualEntry != null ? Number(plan.actualEntry) : Number(plan.plannedEntry),
      plannedVolume:
        plan.actualVolume != null
          ? Number(plan.actualVolume)
          : plan.plannedVolume != null
            ? Number(plan.plannedVolume)
            : null,
      plannedEntryTime: plan.plannedEntryTime?.toISOString() ?? null,
      executedAt: plan.executedAt?.toISOString() ?? null,
    },
    positions.map((p) => ({
      positionId: p.id,
      symbol: p.symbol,
      direction: p.direction === "SHORT" ? "SHORT" : "LONG",
      volumeLots: Number(p.volumeLots),
      entryPrice: Number(p.entryPrice),
      openTime: p.openTime.toISOString(),
    })),
  );
  const byId = new Map(positions.map((p) => [p.id, p]));
  const candidates = suggestions.map((s) => {
    const p = byId.get(s.positionId)!;
    return {
      positionId: s.positionId,
      ticket: p.ticket,
      symbol: p.symbol,
      direction: p.direction,
      volumeLots: Number(p.volumeLots),
      entryPrice: Number(p.entryPrice),
      openTime: p.openTime.toISOString(),
      score: s.score,
      strength: s.strength,
      matched: s.matched,
      mismatches: s.mismatches,
    };
  });
  return { ok: true, candidates };
}

// ─── Serializable calc preview (§4 — the client never runs math) ─────────────

export interface PlannerCalcPreview {
  ok: boolean;
  errors: { code: string; message: string }[];
  warnings: { code: string; message: string }[];
  assumptions: string[];
  forexDirection: "LONG" | "SHORT";
  entryPrice: string | null;
  stopLossPrice: string | null;
  stopLossDistancePrice: string | null;
  stopLossDistancePips: string | null;
  pipValuePerLot: string | null;
  pipValuePerLotQuote: string | null;
  conversionPath: string[];
  conversionEstimated: boolean;
  conversionStale: boolean;
  riskMode: "PERCENT" | "FIXED" | null;
  intendedRisk: string | null;
  theoreticalLots: string | null;
  normalizedLots: string | null;
  plannedVolumeUsed: string | null;
  estimatedActualRisk: string | null;
  estimatedActualRiskPercent: string | null;
  remainingRiskBudget: string | null;
  targets: {
    level: number;
    valid: boolean;
    error: string | null;
    price: string | null;
    distancePips: string | null;
    rrRatio: string | null;
    rewardAccount: string | null;
    partialPercent: number | null;
  }[];
  blendedRR: string | null;
  blendedRewardAccount: string | null;
  blendBasis: string | null;
  marginEstimate: string | null;
  marginEstimateQuote: string | null;
  notionalExposureQuote: string | null;
  notionalExposureAccount: string | null;
  marginApproximate: boolean | null;
  basisValue: string | null;
  riskBasis: string;
}

/** Decimals are JSON-hostile — serialize every numeric to a fixed string. */
export function serializePlannerCalc(calc: PlannerCalcResult): PlannerCalcPreview {
  const d = (v: Decimal | null | undefined, places = 6): string | null =>
    v == null ? null : v.toFixed(places);
  return {
    ok: calc.ok,
    errors: calc.errors,
    warnings: calc.warnings,
    assumptions: calc.assumptions,
    forexDirection: calc.forexDirection,
    entryPrice: d(calc.entryPrice, 8),
    stopLossPrice: d(calc.stopLossPrice, 8),
    stopLossDistancePrice: d(calc.stopLossDistancePrice, 8),
    stopLossDistancePips: d(calc.stopLossDistancePips, 1),
    pipValuePerLot: d(calc.pipValuePerLot, 6),
    pipValuePerLotQuote: d(calc.pipValuePerLotQuote, 6),
    conversionPath: calc.conversionPath,
    conversionEstimated: calc.conversionEstimated,
    conversionStale: calc.conversionStale,
    riskMode: calc.riskMode,
    intendedRisk: d(calc.intendedRisk, 2),
    theoreticalLots: d(calc.theoreticalLots, 2),
    normalizedLots: d(calc.normalizedLots, 2),
    plannedVolumeUsed: d(calc.plannedVolumeUsed, 2),
    estimatedActualRisk: d(calc.estimatedActualRisk, 2),
    estimatedActualRiskPercent: d(calc.estimatedActualRiskPercent, 3),
    remainingRiskBudget: d(calc.remainingRiskBudget, 2),
    targets: calc.targets.map((t) => ({
      level: t.level,
      valid: t.valid,
      error: t.error,
      price: d(t.price, 8),
      distancePips: d(t.distancePips, 1),
      rrRatio: d(t.rrRatio, 3),
      rewardAccount: d(t.rewardAccount, 2),
      partialPercent: t.partialPercent,
    })),
    blendedRR: d(calc.blendedRR, 3),
    blendedRewardAccount: d(calc.blendedRewardAccount, 2),
    blendBasis: calc.blendBasis,
    marginEstimate: d(calc.marginEstimate, 2),
    marginEstimateQuote: d(calc.marginEstimateQuote, 2),
    notionalExposureQuote: d(calc.notionalExposureQuote, 2),
    notionalExposureAccount: d(calc.notionalExposureAccount, 2),
    marginApproximate: calc.marginApproximate,
    basisValue: d(calc.basisValue, 2),
    riskBasis: calc.riskBasis,
  };
}
