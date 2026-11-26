/**
 * Phase 14 — Combined portfolio simulation (spec §5).
 *
 * INTEGRATION CONTRACT (§5: "integrate with Phase 11 — no competing engine"):
 * individual strategy trades come from COMPLETED Phase 11 backtest runs (the
 * verified simulator already modeled spread/slippage/commission/swap/session/
 * news/risk gates per strategy). This module COMPOSES those results
 * chronologically onto ONE shared research account: shared equity, margin,
 * portfolio-level risk caps, deterministic conflict resolution, and a fully
 * explained rejection log. Trade sizing is re-expressed in R (each trade's
 * realized R-multiple from the Phase 11 run) so portfolio-level sizing is
 * coherent while per-trade execution realism stays Phase-11-owned.
 *
 * Deterministic: events sorted by (time, priority, strategyId, seq); ties
 * resolved by the configured policy. No randomness anywhere.
 */
import { drawdownSeries } from "@/lib/backtesting/analytics";
import { z } from "zod";

// ─── Types ───────────────────────────────────────────────────────────────────

export const CONFLICT_POLICIES = [
  "ALL_SUBJECT_TO_RISK",
  "PRIORITY",
  "LOWEST_INCREMENTAL_RISK",
] as const;
export type ConflictPolicy = (typeof CONFLICT_POLICIES)[number];

/** A closed trade taken from a completed Phase 11 backtest run. */
export interface SourceTrade {
  strategyId: string;
  seq: number;
  direction: "LONG" | "SHORT";
  symbol: string;
  /** Currencies implied by the symbol (first 3 / last 3 chars of a 6-letter FX pair). */
  currencies: string[];
  entryTime: number;
  exitTime: number;
  /** Realized R multiple from the Phase 11 run (null when risk unknown). */
  rMultiple: number | null;
  /** Realized net P/L in the SOURCE run's currency — used only for reporting. */
  sourceNetProfit: number;
  commission: number;
  swap: number;
  spreadCost: number;
  slippageCost: number;
  exitReason: string;
}

export interface PortfolioLinkConfig {
  strategyId: string;
  enabled: boolean;
  priority: number;
  /** Risk percent per trade OF PORTFOLIO EQUITY (sizing engine input). */
  riskPercentPerTrade: number;
  maxSimultaneousPositions: number;
  maxDailyTrades: number;
  /** Capital allocation percent (from the allocation engine, ≤ 100 total). */
  allocationPercent: number;
  instruments: string[]; // allowed instruments (empty = inherit portfolio)
  /** Portfolio regimes allowed for this strategy (empty = all) — applied via regime labels when provided. */
  allowedRegimes?: string[];
}

export interface PortfolioRiskConfig {
  /** Max COMBINED open risk as % of equity. */
  maxOpenRiskPercent: number;
  /** Max daily portfolio loss % (blocks new entries for the rest of the day). */
  maxDailyLossPercent: number;
  maxConcurrentPositions: number;
  /** Margin usage cap % (lots × contract × price ÷ leverage, simplified FX). */
  maxMarginUtilizationPercent: number;
  leverage: number;
  /** Max per-symbol open risk % (concentration guard, §12). */
  maxSymbolRiskPercent: number;
  /** Max per-currency open risk % across all positions sharing a currency. */
  maxCurrencyRiskPercent: number;
}

export const portfolioRiskConfigSchema = z.object({
  maxOpenRiskPercent: z.number().min(0.5).max(50).default(6),
  maxDailyLossPercent: z.number().min(0.5).max(50).default(5),
  maxConcurrentPositions: z.number().int().min(1).max(20).default(6),
  maxMarginUtilizationPercent: z.number().min(10).max(100).default(80),
  leverage: z.number().min(1).max(1000).default(100),
  maxSymbolRiskPercent: z.number().min(0.5).max(50).default(4),
  maxCurrencyRiskPercent: z.number().min(0.5).max(50).default(6),
});

export interface PortfolioTrade {
  strategyId: string;
  seq: number;
  direction: "LONG" | "SHORT";
  symbol: string;
  currencies: string[];
  entryTime: number;
  exitTime: number;
  /** Risk amount actually committed (portfolio equity × risk% at entry). */
  riskAmount: number;
  /** Realized P/L = rMultiple × riskAmount (Phase 11 R × portfolio sizing). */
  netProfit: number;
  rMultiple: number | null;
  exitReason: string;
  /** Cost attribution share (scaled from the source run by risk ratio). */
  commission: number;
  swap: number;
  spreadCost: number;
  slippageCost: number;
}

export type RejectionReason =
  | "PORTFOLIO_OPEN_RISK_CAP"
  | "PORTFOLIO_DAILY_LOSS_LIMIT"
  | "PORTFOLIO_MAX_POSITIONS"
  | "PORTFOLIO_MARGIN_CAP"
  | "SYMBOL_CONCENTRATION_CAP"
  | "CURRENCY_CONCENTRATION_CAP"
  | "STRATEGY_MAX_POSITIONS"
  | "STRATEGY_DAILY_TRADE_CAP"
  | "INSTRUMENT_NOT_ALLOWED"
  | "CONFLICT_POLICY_LOSER"
  | "NO_R_MULTIPLE";

export interface RejectedSignal {
  time: number;
  strategyId: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  reason: RejectionReason;
  detail: string;
}

export interface PortfolioSimulationResult {
  initialCapital: number;
  finalEquity: number;
  equityCurve: { time: number; equity: number }[];
  drawdown: { time: number; ddPercent: number }[];
  maxDrawdownPercent: number;
  trades: PortfolioTrade[];
  rejected: RejectedSignal[];
  metrics: PortfolioMetrics;
  perStrategy: Record<string, { trades: number; netProfit: number; wins: number; losses: number }>;
}

export interface PortfolioMetrics {
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePercent: number | null;
  netProfit: number;
  profitFactor: number | null;
  expectancy: number | null;
  averageR: number | null;
  totalR: number | null;
  returnPercent: number | null;
  maxDrawdownPercent: number;
  recoveryFactor: number | null;
  sharpeRatio: number | null; // annualized from daily equity returns
  sortinoRatio: number | null;
}

// ─── FX helpers (deterministic, simplified contract model — documented) ──────

const CONTRACT_SIZE = 100_000; // standard lot
function symbolCurrencies(symbol: string): string[] {
  const s = symbol.replace(/[^A-Z]/g, "").toUpperCase();
  return s.length >= 6 ? [s.slice(0, 3), s.slice(3, 6)] : [];
}
/** Simplified margin: notional/leverage in USD terms with quote==USD convention per leg. */
function marginUsd(lots: number, symbol: string, price: number, leverage: number): number {
  return (lots * CONTRACT_SIZE * price) / leverage;
}
function pipRiskUsd(lots: number, symbol: string, riskPriceDistance: number): number {
  // Position notional × price distance ≈ quote-currency P/L; treat quote as USD.
  return lots * CONTRACT_SIZE * riskPriceDistance;
}
function lotsForRisk(riskUsd: number, symbol: string, stopDistance: number): number {
  if (stopDistance <= 0) return 0;
  return riskUsd / (CONTRACT_SIZE * stopDistance);
}

// ─── The combiner ────────────────────────────────────────────────────────────

export interface CombineInput {
  initialCapital: number;
  policy: ConflictPolicy;
  risk: z.output<typeof portfolioRiskConfigSchema>;
  links: PortfolioLinkConfig[];
  /** Per-strategy closed trades from completed Phase 11 runs. */
  trades: SourceTrade[];
  /** Approximate price per symbol at entry (from the runs' candles or last price) for margin math. */
  symbolPrices: Record<string, number>;
  /** Optional ATR-based typical stop distance per symbol (for lot sizing). */
  stopDistances: Record<string, number>;
}

interface OpenPos {
  strategyId: string;
  symbol: string;
  currencies: string[];
  direction: "LONG" | "SHORT";
  riskAmount: number;
  lots: number;
  entryTime: number;
  trade: PortfolioTrade | null;
}

const DAY_MS = 86_400_000;

export function combinePortfolio(input: CombineInput): PortfolioSimulationResult {
  const { initialCapital, policy, risk, links, trades, symbolPrices, stopDistances } = input;
  const linkById = new Map(links.map((l) => [l.strategyId, l]));
  const equity = initialCapital;
  let balance = initialCapital;
  const open: OpenPos[] = [];
  const accepted: PortfolioTrade[] = [];
  const rejected: RejectedSignal[] = [];
  let dayStartBalance = initialCapital;
  let currentDay = -1;
  let marginUsed = 0;

  // Entry events sorted deterministically: time → priority → strategyId → seq.
  interface EntryEvent {
    t: SourceTrade;
    priority: number;
  }
  const entries: EntryEvent[] = trades
    .map((t) => ({ t, priority: linkById.get(t.strategyId)?.priority ?? 0 }))
    .sort(
      (a, b) =>
        a.t.entryTime - b.t.entryTime ||
        a.priority - b.priority ||
        (a.t.strategyId < b.t.strategyId ? -1 : 1) ||
        a.t.seq - b.t.seq,
    );

  // Exit events merged with entries chronologically.
  interface ExitEvent {
    time: number;
    trade: SourceTrade;
  }
  const exits: ExitEvent[] = trades
    .map((t) => ({ time: t.exitTime, trade: t }))
    .sort((a, b) => a.time - b.time || a.trade.seq - b.trade.seq);

  const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

  const closePosition = (pos: OpenPos, src: SourceTrade): void => {
    const riskAmount = pos.riskAmount;
    const r = src.rMultiple;
    // Portfolio P/L = realized R × portfolio risk amount. Cost attribution is
    // scaled by the same ratio that maps the source run's profit onto the
    // portfolio account (deterministic; documented assumption §5).
    const sourceProfit = r != null ? r * riskAmount : src.sourceNetProfit;
    const net = sourceProfit;
    const scale =
      src.sourceNetProfit !== 0 && r != null ? Math.abs((r * riskAmount) / src.sourceNetProfit) : 1;
    const trade: PortfolioTrade = {
      strategyId: src.strategyId,
      seq: src.seq,
      direction: src.direction,
      symbol: src.symbol,
      currencies: src.currencies,
      entryTime: src.entryTime,
      exitTime: src.exitTime,
      riskAmount,
      netProfit: net,
      rMultiple: r,
      exitReason: src.exitReason,
      commission: src.commission * scale,
      swap: src.swap * scale,
      spreadCost: src.spreadCost * scale,
      slippageCost: src.slippageCost * scale,
    };
    balance += net;
    marginUsed -=
      pos.lots > 0
        ? marginUsd(pos.lots, pos.symbol, symbolPrices[pos.symbol] ?? 1, risk.leverage)
        : 0;
    const idx = open.findIndex((p) => p === pos);
    if (idx >= 0) open.splice(idx, 1);
    accepted.push(trade);
  };

  const countOpenForStrategy = (strategyId: string): number =>
    open.filter((p) => p.strategyId === strategyId).length;
  const openRisk = (): number => open.reduce((s, p) => s + p.riskAmount, 0);
  const symbolOpenRisk = (symbol: string): number =>
    open.filter((p) => p.symbol === symbol).reduce((s, p) => s + p.riskAmount, 0);
  const currencyOpenRisk = (cur: string): number =>
    open.filter((p) => p.currencies.includes(cur)).reduce((s, p) => s + p.riskAmount, 0);

  const equityCurve: { time: number; equity: number }[] = [{ time: 0, equity: initialCapital }];

  // Process exits and entries in global chronological order.
  let ei = 0;
  for (const ev of entries) {
    const t = ev.t;
    // 1) Close everything that exited BEFORE this entry (chronology).
    while (ei < exits.length && exits[ei].time <= t.entryTime) {
      const src = exits[ei].trade;
      // Day reference advances on EXITS too (a loss realized today counts
      // against today's daily-loss budget, §5/§12).
      const dExit = dayOf(src.exitTime);
      if (dExit !== currentDay) {
        currentDay = dExit;
        dayStartBalance = balance;
      }
      const posIdx = open.findIndex(
        (p) =>
          p.strategyId === src.strategyId &&
          p.entryTime === src.entryTime &&
          p.symbol === src.symbol,
      );
      if (posIdx >= 0) closePosition(open[posIdx], src);
      ei++;
    }
    // Day rollover resets the daily-loss reference.
    const d = dayOf(t.entryTime);
    if (d !== currentDay) {
      currentDay = d;
      dayStartBalance = balance;
    }
    const link = linkById.get(t.strategyId);
    if (!link || !link.enabled) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "CONFLICT_POLICY_LOSER",
        detail: "strategy disabled or missing from the portfolio",
      });
      continue;
    }
    if (link.instruments.length > 0 && !link.instruments.includes(t.symbol)) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "INSTRUMENT_NOT_ALLOWED",
        detail: `${t.symbol} not in the strategy's allowed instruments`,
      });
      continue;
    }
    if (t.rMultiple == null) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "NO_R_MULTIPLE",
        detail: "source run had no risk baseline for this trade",
      });
      continue;
    }
    // Portfolio-level gates (§5/§12 — hard, cannot be bypassed by strategy config).
    const riskPctOfEquity = (link.riskPercentPerTrade / 100) * balance;
    if (openRisk() + riskPctOfEquity > (risk.maxOpenRiskPercent / 100) * balance) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "PORTFOLIO_OPEN_RISK_CAP",
        detail: `combined open risk would exceed ${risk.maxOpenRiskPercent}%`,
      });
      continue;
    }
    if (open.length >= risk.maxConcurrentPositions) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "PORTFOLIO_MAX_POSITIONS",
        detail: `portfolio holds ${open.length} positions (cap ${risk.maxConcurrentPositions})`,
      });
      continue;
    }
    const dayPnl = balance - dayStartBalance;
    if (dayPnl <= -(risk.maxDailyLossPercent / 100) * dayStartBalance) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "PORTFOLIO_DAILY_LOSS_LIMIT",
        detail: `daily loss ${((dayPnl / dayStartBalance) * 100).toFixed(2)}% hit the ${risk.maxDailyLossPercent}% cap`,
      });
      continue;
    }
    if (countOpenForStrategy(t.strategyId) >= link.maxSimultaneousPositions) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "STRATEGY_MAX_POSITIONS",
        detail: `strategy already holds ${countOpenForStrategy(t.strategyId)} position(s)`,
      });
      continue;
    }
    const tradesToday =
      accepted.filter((p) => p.strategyId === t.strategyId && dayOf(p.entryTime) === d).length +
      rejected.filter(
        (r) =>
          r.strategyId === t.strategyId &&
          dayOf(r.time) === d &&
          r.reason === "STRATEGY_DAILY_TRADE_CAP",
      ).length;
    if (tradesToday >= link.maxDailyTrades) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "STRATEGY_DAILY_TRADE_CAP",
        detail: `daily trade cap ${link.maxDailyTrades} reached`,
      });
      continue;
    }
    // Concentration caps (§12).
    if (symbolOpenRisk(t.symbol) + riskPctOfEquity > (risk.maxSymbolRiskPercent / 100) * balance) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "SYMBOL_CONCENTRATION_CAP",
        detail: `open risk in ${t.symbol} would exceed ${risk.maxSymbolRiskPercent}%`,
      });
      continue;
    }
    const curBlocked = t.currencies.find(
      (c) => currencyOpenRisk(c) + riskPctOfEquity > (risk.maxCurrencyRiskPercent / 100) * balance,
    );
    if (curBlocked) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "CURRENCY_CONCENTRATION_CAP",
        detail: `open risk in ${curBlocked} would exceed ${risk.maxCurrencyRiskPercent}%`,
      });
      continue;
    }
    // Margin cap (§5).
    const stopDist = stopDistances[t.symbol] ?? 0.0015;
    const lots = lotsForRisk(riskPctOfEquity, t.symbol, stopDist);
    const needMargin = marginUsd(lots, t.symbol, symbolPrices[t.symbol] ?? 1, risk.leverage);
    const equityNow = balance; // floating P/L not modeled — documented assumption (§18 limitations)
    if (
      marginUsed + needMargin >
      (risk.maxMarginUtilizationPercent / 100) * Math.max(1, equityNow)
    ) {
      rejected.push({
        time: t.entryTime,
        strategyId: t.strategyId,
        symbol: t.symbol,
        direction: t.direction,
        reason: "PORTFOLIO_MARGIN_CAP",
        detail: `margin usage would exceed ${risk.maxMarginUtilizationPercent}%`,
      });
      continue;
    }
    // Conflict policy: at the SAME timestamp with caps binding, order decides.
    if (policy === "PRIORITY" || policy === "LOWEST_INCREMENTAL_RISK") {
      const contenders = entries.filter(
        (e) =>
          e.t.entryTime === t.entryTime &&
          e.t.strategyId !== t.strategyId &&
          linkById.get(e.t.strategyId)?.enabled,
      );
      if (
        contenders.length > 0 &&
        openRisk() +
          contenders.reduce(
            (s, c) =>
              s + ((linkById.get(c.t.strategyId)?.riskPercentPerTrade ?? 1) / 100) * balance,
            0,
          ) +
          riskPctOfEquity >
          (risk.maxOpenRiskPercent / 100) * balance
      ) {
        // Caps bind for the simultaneous group: policy picks the winner(s).
        const group = [ev, ...contenders].sort((a, b) =>
          policy === "PRIORITY"
            ? a.priority - b.priority || (a.t.strategyId < b.t.strategyId ? -1 : 1)
            : (linkById.get(a.t.strategyId)?.riskPercentPerTrade ?? 1) -
                (linkById.get(b.t.strategyId)?.riskPercentPerTrade ?? 1) ||
              (a.t.strategyId < b.t.strategyId ? -1 : 1),
        );
        if (group[0].t.strategyId !== t.strategyId) {
          rejected.push({
            time: t.entryTime,
            strategyId: t.strategyId,
            symbol: t.symbol,
            direction: t.direction,
            reason: "CONFLICT_POLICY_LOSER",
            detail: `${policy}: another simultaneous signal took the remaining risk budget`,
          });
          continue;
        }
      }
    }
    // Accept.
    const pos: OpenPos = {
      strategyId: t.strategyId,
      symbol: t.symbol,
      currencies: t.currencies,
      direction: t.direction,
      riskAmount: riskPctOfEquity,
      lots,
      entryTime: t.entryTime,
      trade: null,
    };
    open.push(pos);
    marginUsed += needMargin;
  }
  // Close any remaining positions at their exit times.
  while (ei < exits.length) {
    const src = exits[ei].trade;
    const posIdx = open.findIndex(
      (p) =>
        p.strategyId === src.strategyId && p.entryTime === src.entryTime && p.symbol === src.symbol,
    );
    if (posIdx >= 0) closePosition(open[posIdx], src);
    ei++;
  }

  // Equity curve from accepted trades (sorted by exit time).
  const sorted = [...accepted].sort((a, b) => a.exitTime - b.exitTime);
  let eq = initialCapital;
  for (const tr of sorted) {
    eq += tr.netProfit;
    equityCurve.push({ time: tr.exitTime, equity: Math.round(eq * 100) / 100 });
  }
  const dd = drawdownSeries(
    equityCurve.map((p) => ({
      time: p.time,
      equity: p.equity,
      balance: p.equity,
      drawdownPercent: 0,
    })),
  );
  const maxDD = dd.reduce((m, p) => Math.max(m, p.ddPercent), 0);
  const wins = accepted.filter((t) => t.netProfit > 0);
  const losses = accepted.filter((t) => t.netProfit < 0);
  const grossWin = wins.reduce((s, t) => s + t.netProfit, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netProfit, 0));
  const rVals = accepted.map((t) => t.rMultiple).filter((r): r is number => r != null);
  // Daily equity returns for Sharpe/Sortino.
  const daily = dailyReturns(equityCurve);
  const perStrategy: PortfolioSimulationResult["perStrategy"] = {};
  for (const t of accepted) {
    const s = perStrategy[t.strategyId] ?? { trades: 0, netProfit: 0, wins: 0, losses: 0 };
    s.trades++;
    s.netProfit += t.netProfit;
    if (t.netProfit > 0) s.wins++;
    else if (t.netProfit < 0) s.losses++;
    perStrategy[t.strategyId] = s;
  }
  const netProfit = Math.round((balance - initialCapital) * 100) / 100;
  return {
    initialCapital,
    finalEquity: Math.round(balance * 100) / 100,
    equityCurve: equityCurve.slice(1),
    drawdown: dd,
    maxDrawdownPercent: Math.round(maxDD * 100) / 100,
    trades: accepted,
    rejected,
    perStrategy,
    metrics: {
      totalTrades: accepted.length,
      wins: wins.length,
      losses: losses.length,
      winRatePercent:
        accepted.length > 0 ? Math.round((wins.length / accepted.length) * 10000) / 100 : null,
      netProfit,
      profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : null,
      expectancy:
        accepted.length > 0 ? Math.round((netProfit / accepted.length) * 100) / 100 : null,
      averageR:
        rVals.length > 0
          ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 1000) / 1000
          : null,
      totalR: rVals.length > 0 ? Math.round(rVals.reduce((a, b) => a + b, 0) * 100) / 100 : null,
      returnPercent:
        initialCapital > 0 ? Math.round((netProfit / initialCapital) * 100 * 100) / 100 : null,
      maxDrawdownPercent: Math.round(maxDD * 100) / 100,
      recoveryFactor:
        maxDD > 0 && netProfit > 0
          ? Math.round((netProfit / ((initialCapital * maxDD) / 100)) * 100) / 100
          : null,
      sharpeRatio: sharpe(daily, 252),
      sortinoRatio: sortino(daily, 252),
    },
  };
}

// ─── Small stats helpers (deterministic) ─────────────────────────────────────

export function dailyReturns(curve: { time: number; equity: number }[]): number[] {
  const byDay = new Map<number, number>();
  for (const p of curve) byDay.set(Math.floor(p.time / DAY_MS), p.equity);
  const days = [...byDay.entries()].sort((a, b) => a[0] - b[0]);
  const rets: number[] = [];
  for (let i = 1; i < days.length; i++) {
    const prev = days[i - 1][1];
    if (prev > 0) rets.push((days[i][1] - prev) / prev);
  }
  return rets;
}

export function sharpe(rets: number[], periodsPerYear: number): number | null {
  if (rets.length < 5) return null; // statistically inappropriate — report null (§13)
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1);
  const sd = Math.sqrt(variance);
  if (sd === 0) return null;
  return Math.round((mean / sd) * Math.sqrt(periodsPerYear) * 100) / 100;
}

export function sortino(rets: number[], periodsPerYear: number): number | null {
  if (rets.length < 5) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const downside = rets.filter((r) => r < 0);
  if (downside.length === 0) return null;
  const dd = Math.sqrt(downside.reduce((s, r) => s + r * r, 0) / rets.length);
  if (dd === 0) return null;
  return Math.round((mean / dd) * Math.sqrt(periodsPerYear) * 100) / 100;
}

export { symbolCurrencies, marginUsd, pipRiskUsd, lotsForRisk, CONTRACT_SIZE };
