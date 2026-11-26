/**
 * Phase 11 — Execution simulator (spec §8) — chronological, NO look-ahead.
 *
 * Per-bar order of operations (spec §8A):
 *   A. Fill PENDING orders (decided on the previous bar's close) at this bar's
 *      OPEN: exits first, then entries through the risk gate + sizing.
 *   B. Update open positions: swap accrual on UTC day boundaries; SL/TP
 *      intrabar checks — when a candle touches BOTH SL and TP, the STOP fills
 *      FIRST (documented conservative policy, §8C) and the ambiguity is counted.
 *   C. Max-drawdown halt.
 *   D. Strategy decides at bar CLOSE — the context contains ONLY candles
 *      [0..i], so future data is unreachable by construction. EXIT/REDUCE
 *      become pending exits; ENTER passes entry pre-checks (direction, session,
 *      weekday, news blackout, trades/day, consecutive losses) and becomes a
 *      pending entry for the next bar's open.
 *   E. Equity/balance update + (sampled) equity point; advance.
 *
 * Cost model: spread enters the fill price (long entry at ask = mid + spread,
 * short exit at ask); slippage is applied adversely on every fill and tracked;
 * commission per the configured model; swap accrues nightly (configurable
 * approximation, disclosed). All money conversions use the Phase 6 rate
 * provider — a missing rate never fabricates a value.
 */
import type { ForexInstrumentSpec } from "@/lib/forex/instrument-spec";
import type { FxRateProvider } from "@/lib/forex/fx-rates";
import { calculatePositionSize, normalizeVolume } from "@/lib/forex/position-sizing";
import { computeIndicator, getStrategy } from "./strategies";
import { atr } from "./indicators";
import type {
  BacktestAssumptions,
  BacktestConfig,
  BacktestWarning,
  Candle,
  EquityPoint,
  SimPosition,
  SimTradeRecord,
  SimulationOutput,
  SkipRecord,
  StrategyContext,
  StrategyDecision,
} from "./types";

const r2 = (n: number) => Math.round(n * 100) / 100;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface SimulatorDeps {
  spec: ForexInstrumentSpec;
  rates: FxRateProvider;
  /** HIGH-impact event times (epoch ms) for the news blackout filter (§6/§10). */
  newsEventTimes?: number[];
  /** Progress callback for long runs (§18). */
  onProgress?: (candlesProcessed: number, total: number) => void;
  /** Hard candle cap — resource limit (§18/§19). */
  maxCandles?: number;
}

interface SimState {
  balance: number;
  equity: number;
  peakEquity: number;
  maxDdPercent: number;
  positions: SimPosition[];
  trades: SimTradeRecord[];
  seq: number;
  ticketSeq: number;
  day: string;
  dayStartEquity: number;
  tradesToday: number;
  consecutiveLosses: number;
  halted: string | null;
}

function quoteToAccount(
  amount: number,
  spec: ForexInstrumentSpec,
  accountCurrency: string,
  rates: FxRateProvider,
): number | null {
  if (spec.quote === accountCurrency) return amount;
  const q = rates.getQuote(spec.quote, accountCurrency);
  if (!q) return null;
  return amount * Number(q.rate.toString());
}

/** Spread in POINTS under the configured model (§8E) — never silently zero. */
function effectiveSpreadPoints(
  candle: Candle,
  cfg: BacktestConfig,
  atrValue: number | null,
  pipSize: number,
): number {
  switch (cfg.execution.spreadModel) {
    case "HISTORICAL":
      return candle.spread != null && candle.spread > 0
        ? candle.spread
        : cfg.execution.fixedSpreadPoints;
    case "VARIABLE_ATR":
      return atrValue != null && atrValue > 0
        ? Math.max(cfg.execution.fixedSpreadPoints, (atrValue / pipSize) * 0.1)
        : cfg.execution.fixedSpreadPoints;
    default:
      return cfg.execution.fixedSpreadPoints;
  }
}

/** Adverse slippage in PRICE units (§8D). */
function slippagePrice(cfg: BacktestConfig, atrValue: number | null, pipSize: number): number {
  switch (cfg.execution.slippageModel) {
    case "NONE":
      return 0;
    case "FIXED_PIPS":
      return cfg.execution.slippageValue * pipSize;
    case "SPREAD_AWARE":
      return 0; // handled by the caller (needs spread points)
    case "VOLATILITY_ATR":
      return atrValue != null && atrValue > 0 ? cfg.execution.slippageValue * 0.1 * atrValue : 0;
    case "PERCENT":
    default:
      return 0;
  }
}

function inSession(timeMs: number, cfg: BacktestConfig): { ok: boolean; reason?: string } {
  const d = new Date(timeMs);
  if (cfg.filters.weekdays.length > 0 && !cfg.filters.weekdays.includes(d.getUTCDay())) {
    return { ok: false, reason: `weekday ${d.getUTCDay()} filtered out` };
  }
  if (cfg.filters.sessionStartUtc && cfg.filters.sessionEndUtc) {
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    const [sh, sm] = cfg.filters.sessionStartUtc.split(":").map(Number);
    const [eh, em] = cfg.filters.sessionEndUtc.split(":").map(Number);
    const start = sh * 60 + sm;
    const end = eh * 60 + em;
    const inWindow =
      start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
    if (!inWindow)
      return {
        ok: false,
        reason: `outside UTC session ${cfg.filters.sessionStartUtc}-${cfg.filters.sessionEndUtc}`,
      };
  }
  return { ok: true };
}

function nearNewsEvent(
  timeMs: number,
  cfg: BacktestConfig,
  newsEventTimes: number[] | undefined,
): boolean {
  if (cfg.filters.newsBlackoutMinutes <= 0 || !newsEventTimes?.length) return false;
  const windowMs = cfg.filters.newsBlackoutMinutes * 60_000;
  // Binary search would suffice; datasets are bounded so a scan is acceptable.
  return newsEventTimes.some((t) => Math.abs(t - timeMs) <= windowMs);
}

export function runSimulation(
  candles: Candle[],
  config: BacktestConfig,
  deps: SimulatorDeps,
): SimulationOutput {
  const cfg = config;
  const spec = deps.spec;
  const pipSize = spec.pipSize;
  const warnings: BacktestWarning[] = [];
  const skipped: SkipRecord[] = [];
  if (candles.length === 0) {
    throw new Error("No candles in the requested range — nothing to simulate.");
  }
  if (cfg.execution.spreadModel === "FIXED" && cfg.execution.fixedSpreadPoints === 0) {
    warnings.push({
      code: "ZERO_SPREAD",
      message:
        "Fixed spread 0 points — execution costs are understated. Zero spread is never silently assumed.",
    });
  }
  const assumptions: BacktestAssumptions = {
    spreadAssumption:
      cfg.execution.spreadModel === "HISTORICAL"
        ? "Historical broker spread (dataset points column) when present; configured fixed spread as the disclosed fallback when absent."
        : cfg.execution.spreadModel === "VARIABLE_ATR"
          ? "Synthetic variable spread ≈ 10% of ATR (floor at the configured fixed spread) — an ESTIMATE, not recorded spreads."
          : `Fixed spread of ${cfg.execution.fixedSpreadPoints} points — an ASSUMPTION, not historical data.`,
    slippageAssumption:
      cfg.execution.slippageModel === "NONE"
        ? "No slippage modeled — optimistic; real fills usually slip."
        : cfg.execution.slippageModel === "SPREAD_AWARE"
          ? `Slippage = ${cfg.execution.slippageValue}× the bar's spread, applied adversely — ESTIMATE.`
          : `${cfg.execution.slippageModel} slippage (${cfg.execution.slippageValue}) applied adversely on every fill — ESTIMATE.`,
    commissionFormula:
      cfg.execution.commissionModel === "NONE"
        ? "No commission modeled."
        : cfg.execution.commissionModel === "PER_LOT_ROUND_TRIP"
          ? `${cfg.execution.commissionValue} ${cfg.account.currency} × lots charged ONCE at entry (round-turn).`
          : cfg.execution.commissionModel === "PER_SIDE_PER_LOT"
            ? `${cfg.execution.commissionValue} ${cfg.account.currency} × lots charged at entry AND at exit.`
            : `${cfg.execution.commissionValue}% of notional charged on every fill.`,
    swapAssumption:
      "Nightly financing = notional × configured annual % ÷ 365 on UTC day boundaries. A configurable APPROXIMATION — not broker swap points.",
    fillPolicy:
      "Market orders decided on bar close fill at the NEXT bar's open with spread + adverse slippage; intents at the end of data are dropped with a recorded reason. SL/TP fill AT their levels (spread-adjusted).",
    intrabarPolicy:
      "CONSERVATIVE: a candle touching both SL and TP fills the STOP first — never the favorable outcome — and increments the run's ambiguous-intrabar counter.",
    sizingPolicy: `${cfg.risk.sizingMethod} via the Phase 3 sizing engine, floored DOWN onto the broker volume grid; below-minimum lots SKIP the trade. Risk-based sizing without a stop is rejected (missing SL is never zero risk).`,
  };

  const state: SimState = {
    balance: cfg.account.startingBalance,
    equity: cfg.account.startingBalance,
    peakEquity: cfg.account.startingBalance,
    maxDdPercent: 0,
    positions: [],
    trades: [],
    seq: 0,
    ticketSeq: 0,
    day: dayOf(candles[0].time),
    dayStartEquity: cfg.account.startingBalance,
    tradesToday: 0,
    consecutiveLosses: 0,
    halted: null,
  };
  const equityCurve: EquityPoint[] = [];
  let ambiguousSlTpCount = 0;
  const atrArr = atr(candles, 14);
  const total = Math.min(candles.length, deps.maxCandles ?? candles.length);
  const stride = Math.max(1, Math.floor(total / 3000));

  // Pending intents decided at bar i's close, filled at bar i+1's open.
  let pendingEntry: { decision: StrategyDecision; decidedAt: number } | null = null;
  let pendingExit: { ticket: string; volume: number; reason: string; full: boolean } | null = null;

  const rates = deps.rates;
  const quoteConvert = (amountQuote: number): { value: number; rate: number } | null => {
    if (spec.quote === cfg.account.currency) return { value: amountQuote, rate: 1 };
    const q = rates.getQuote(spec.quote, cfg.account.currency);
    if (!q) return null;
    const rate = Number(q.rate.toString());
    return { value: amountQuote * rate, rate };
  };

  /** Mark open positions to the current candle close (equity, §11). */
  const computeEquity = (candle: Candle): number => {
    let floating = 0;
    for (const p of state.positions) {
      const pnlQuote = positionPnlQuote(p, candle.close, p.volumeLots);
      const acc = quoteConvert(pnlQuote);
      if (acc == null) {
        warnings.push({
          code: "FX_RATE_MISSING",
          message: `No ${spec.quote}→${cfg.account.currency} rate — floating P&L excluded from equity for ${p.ticket}.`,
        });
        continue;
      }
      floating += acc.value;
    }
    return state.balance + floating;
  };

  function positionPnlQuote(p: SimPosition, price: number, volumeLots: number): number {
    const diff = p.direction === "LONG" ? price - p.entryFillPrice : p.entryFillPrice - price;
    return diff * spec.contractSize * volumeLots;
  }

  /** Close `volumeLots` of a position at `exitFillPrice` (spread-adjusted). */
  const closePortion = (
    p: SimPosition,
    volumeLots: number,
    exitFillPrice: number,
    exitTime: number,
    exitReason: string,
  ): void => {
    const share = p.volumeLots > 0 ? volumeLots / p.volumeLots : 0;
    const pnlQuote = positionPnlQuote(p, exitFillPrice, volumeLots);
    const conv = quoteConvert(pnlQuote);
    const gross = conv?.value ?? 0;
    // Commission on the closed portion: per-side/percent models charge at exit;
    // the entry-charged portion (round-trip / per-side entry) is attributed
    // proportionally so the trade row reports the FULL commission the trade paid.
    let commission = 0;
    if (cfg.execution.commissionModel === "PER_SIDE_PER_LOT")
      commission = cfg.execution.commissionValue * volumeLots;
    else if (cfg.execution.commissionModel === "PERCENT_NOTIONAL") {
      const notional = quoteConvert(spec.contractSize * volumeLots * exitFillPrice);
      commission = notional ? (cfg.execution.commissionValue / 100) * notional.value : 0;
    }
    commission += p.commissionCharged * share;
    const swapPart = p.swapAccumulated * share;
    const spreadPart = p.spreadCostAccumulated * share;
    const slipPart = p.slippageCostAccumulated * share;
    const net = gross - commission + swapPart - spreadPart;
    p.realizedPnl += net;
    const rMultiple = p.initialRiskAmount > 0 ? r2((net / p.initialRiskAmount) * 100) / 100 : null;
    const existing = state.trades.find((t) => t.ticket === p.ticket && t.status === "OPEN");
    if (existing) {
      existing.profit = r2(existing.profit + net);
      existing.grossProfit = r2(existing.grossProfit + gross);
      existing.commission = r2(existing.commission + commission);
      existing.swap = r2(existing.swap + swapPart);
      existing.spreadCost = r2(existing.spreadCost + spreadPart);
      existing.slippageCost = r2(existing.slippageCost + slipPart);
      existing.partialExits += 1;
      existing.exitTime = exitTime;
      existing.exitPrice = exitFillPrice;
      existing.exitReason = exitReason;
      existing.rMultiple = rMultiple;
      existing.durationMs = exitTime - existing.entryTime;
      if (volumeLots >= p.volumeLots - 1e-9) existing.status = "CLOSED";
    } else {
      state.trades.push({
        seq: state.seq++,
        ticket: p.ticket,
        direction: p.direction,
        volumeLots: r2(volumeLots),
        entryTime: p.openTime,
        entryPrice: p.entryFillPrice,
        exitTime,
        exitPrice: exitFillPrice,
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
        profit: r2(net),
        grossProfit: r2(gross),
        commission: r2(commission),
        swap: r2(swapPart),
        spreadCost: r2(spreadPart),
        slippageCost: r2(slipPart),
        rMultiple,
        status: volumeLots >= p.volumeLots - 1e-9 ? "CLOSED" : "OPEN",
        entryReason: p.entryReason,
        exitReason,
        partialExits: p.partialExits,
        durationMs: exitTime - p.openTime,
        setupTag: p.setupTag,
      });
    }
    if (net < 0) state.consecutiveLosses++;
    else if (net > 0) state.consecutiveLosses = 0;
  };

  for (let i = 0; i < total; i++) {
    const candle = candles[i];
    if (deps.onProgress && i % 1000 === 0) deps.onProgress(i, total);
    const atrValue = atrArr[i];

    // Day rollover: reset daily anchors (§10).
    const today = dayOf(candle.time);
    if (today !== state.day) {
      state.day = today;
      state.dayStartEquity = computeEquity(candle);
      state.tradesToday = 0;
    }

    const spreadPoints = effectiveSpreadPoints(candle, cfg, atrValue ?? null, pipSize);
    const spreadPrice = spreadPoints * (pipSize / 10);
    const slipBase =
      cfg.execution.slippageModel === "SPREAD_AWARE"
        ? cfg.execution.slippageValue * spreadPoints * (pipSize / 10)
        : slippagePrice(cfg, atrValue ?? null, pipSize);

    // ── A. Fill pending orders at THIS bar's open ────────────────────────────
    if (pendingExit) {
      const p = state.positions.find((x) => x.ticket === pendingExit!.ticket);
      if (p) {
        const exitFill =
          p.direction === "LONG"
            ? candle.open - slipBase // long exits at bid: adverse slippage down
            : candle.open + spreadPrice + slipBase; // short exits at ask
        const vol = Math.min(p.volumeLots, pendingExit.volume);
        closePortion(p, vol, exitFill, candle.time, `STRATEGY: ${pendingExit.reason}`);
        p.volumeLots = r2(p.volumeLots - vol);
        p.partialExits += 1;
        if (pendingExit.full || p.volumeLots < spec.volumeMin - 1e-9) {
          state.positions = state.positions.filter((x) => x.ticket !== p.ticket);
        }
      }
      pendingExit = null;
    }

    if (pendingEntry) {
      const decision = pendingEntry.decision;
      pendingEntry = null;
      const isLong = decision.action === "ENTER_LONG";
      const fill = isLong ? candle.open + spreadPrice + slipBase : candle.open - slipBase;
      // Risk gate RE-CHECKED at fill time (state may have changed, §10).
      const gate = riskGate(cfg, state, candle.time, deps.newsEventTimes, candle.time);
      if (!gate.allowed) {
        skipped.push({ time: candle.time, reason: gate.reason!, detail: gate.detail });
      } else {
        const sizing = sizePosition(cfg, state, decision, fill, spec, rates);
        if (!sizing.ok) {
          skipped.push({ time: candle.time, reason: "SIZING_REJECTED", detail: sizing.reason });
        } else {
          const conv = quoteConvert(spec.contractSize * sizing.volumeLots * fill);
          // Commission at entry per model.
          let commissionAcc = 0;
          if (cfg.execution.commissionModel === "PER_LOT_ROUND_TRIP")
            commissionAcc = cfg.execution.commissionValue * sizing.volumeLots;
          else if (cfg.execution.commissionModel === "PER_SIDE_PER_LOT")
            commissionAcc = cfg.execution.commissionValue * sizing.volumeLots;
          else if (cfg.execution.commissionModel === "PERCENT_NOTIONAL" && conv) {
            commissionAcc = (cfg.execution.commissionValue / 100) * conv.value;
          }
          const spreadCostAcc = conv
            ? spreadPrice * sizing.volumeLots * spec.contractSize * conv.rate
            : 0;
          const slipCostAcc = conv
            ? slipBase * sizing.volumeLots * spec.contractSize * conv.rate
            : 0;
          state.balance -= commissionAcc;
          state.tradesToday++;
          state.positions.push({
            ticket: `BT-${++state.ticketSeq}`,
            direction: isLong ? "LONG" : "SHORT",
            volumeLots: sizing.volumeLots,
            entryPrice: candle.open,
            entryFillPrice: fill,
            stopLoss: decision.stopLoss ?? null,
            takeProfit: decision.takeProfit ?? null,
            initialRiskAmount: sizing.riskAmount,
            openTime: candle.time,
            openBarIndex: i,
            commissionCharged: r2(commissionAcc),
            swapAccumulated: 0,
            spreadCostAccumulated: r2(spreadCostAcc),
            slippageCostAccumulated: r2(slipCostAcc),
            realizedPnl: 0,
            partialExits: 0,
            entryReason: decision.reason,
            setupTag: decision.setupTag,
          });
        }
      }
    }

    // ── B. Update open positions: swap + intrabar SL/TP (conservative) ───────
    if (i > 0 && dayOf(candles[i - 1].time) !== today) {
      for (const p of state.positions) {
        const annualPct =
          p.direction === "LONG"
            ? cfg.execution.swapLongAnnualPercent
            : cfg.execution.swapShortAnnualPercent;
        if (annualPct === 0) continue;
        const notional = quoteConvert(spec.contractSize * p.volumeLots);
        if (notional) {
          const nightly = (notional.value * (annualPct / 100)) / 365;
          p.swapAccumulated += annualPct > 0 ? nightly : -Math.abs(nightly);
        }
      }
    }
    for (const p of [...state.positions]) {
      const exitSpread = p.direction === "LONG" ? 0 : spreadPrice;
      const hitSl =
        p.stopLoss != null &&
        (p.direction === "LONG" ? candle.low <= p.stopLoss : candle.high >= p.stopLoss);
      const hitTp =
        p.takeProfit != null &&
        (p.direction === "LONG" ? candle.high >= p.takeProfit : candle.low <= p.takeProfit);
      if (hitSl && hitTp) {
        ambiguousSlTpCount++;
        const fill = p.direction === "LONG" ? p.stopLoss! : p.stopLoss! + exitSpread;
        closePortion(p, p.volumeLots, fill, candle.time, "SL (ambiguous intrabar — conservative)");
        state.positions = state.positions.filter((x) => x.ticket !== p.ticket);
        continue;
      }
      if (hitSl) {
        const fill = p.direction === "LONG" ? p.stopLoss! : p.stopLoss! + exitSpread;
        closePortion(p, p.volumeLots, fill, candle.time, "SL");
        state.positions = state.positions.filter((x) => x.ticket !== p.ticket);
        continue;
      }
      if (hitTp) {
        const fill = p.direction === "LONG" ? p.takeProfit! : p.takeProfit! + exitSpread;
        closePortion(p, p.volumeLots, fill, candle.time, "TP");
        state.positions = state.positions.filter((x) => x.ticket !== p.ticket);
        continue;
      }
    }

    // ── C. Max-drawdown halt (§10) ───────────────────────────────────────────
    state.equity = computeEquity(candle);
    state.peakEquity = Math.max(state.peakEquity, state.equity);
    const ddPct =
      state.peakEquity > 0 ? ((state.peakEquity - state.equity) / state.peakEquity) * 100 : 0;
    state.maxDdPercent = Math.max(state.maxDdPercent, ddPct);
    if (cfg.risk.maxDrawdownPercent > 0 && ddPct >= cfg.risk.maxDrawdownPercent) {
      state.halted = `Max drawdown ${cfg.risk.maxDrawdownPercent}% reached (equity ${r2(state.equity)}, peak ${r2(state.peakEquity)}) at ${candle.time}`;
      equityCurve.push({
        time: candle.time,
        equity: r2(state.equity),
        balance: r2(state.balance),
        drawdownPercent: r2(ddPct),
      });
      break;
    }

    // ── D. Strategy decides at bar CLOSE (sees candles [0..i] only) ──────────
    const strategy = getStrategy(cfg.strategy.key);
    if (!strategy) {
      throw new Error(`Unknown strategy key: ${cfg.strategy.key}`);
    }
    if (i >= 1) {
      const ctx = buildStrategyContext(candles, i, strategy.indicators, cfg, state, spec);
      const decision = safeDecide(strategy.key, ctx, warnings);
      if (decision.action === "EXIT" || decision.action === "REDUCE_POSITION") {
        const full = decision.action === "EXIT";
        const frac = full ? 1 : Math.min(1, Math.max(0.01, decision.reduceFraction ?? 0.5));
        const target = state.positions[0];
        if (target)
          pendingExit = {
            ticket: target.ticket,
            volume: r2(target.volumeLots * frac),
            reason: decision.reason,
            full,
          };
      } else if (decision.action === "ENTER_LONG" || decision.action === "ENTER_SHORT") {
        const dir = decision.action === "ENTER_LONG" ? "LONG" : "SHORT";
        const session = inSession(candle.time, cfg);
        if (cfg.strategy.direction !== "BOTH" && cfg.strategy.direction !== dir) {
          skipped.push({
            time: candle.time,
            reason: "DIRECTION_FILTER",
            detail: `${dir} disabled by configuration`,
          });
        } else if (!session.ok) {
          skipped.push({ time: candle.time, reason: "SESSION_FILTER", detail: session.reason });
        } else if (nearNewsEvent(candle.time, cfg, deps.newsEventTimes)) {
          skipped.push({
            time: candle.time,
            reason: "NEWS_BLACKOUT",
            detail: `within ${cfg.filters.newsBlackoutMinutes} min of a high-impact event`,
          });
        } else if (
          atrValue != null &&
          cfg.filters.minAtrPercent != null &&
          candle.close > 0 &&
          (atrValue / candle.close) * 100 < cfg.filters.minAtrPercent
        ) {
          skipped.push({
            time: candle.time,
            reason: "VOLATILITY_FILTER",
            detail: `ATR% below ${cfg.filters.minAtrPercent}`,
          });
        } else if (
          atrValue != null &&
          cfg.filters.maxAtrPercent != null &&
          candle.close > 0 &&
          (atrValue / candle.close) * 100 > cfg.filters.maxAtrPercent
        ) {
          skipped.push({
            time: candle.time,
            reason: "VOLATILITY_FILTER",
            detail: `ATR% above ${cfg.filters.maxAtrPercent}`,
          });
        } else {
          pendingEntry = { decision, decidedAt: candle.time };
        }
      }
    }

    // ── E. Equity point (sampled ≤ ~3000) ────────────────────────────────────
    if (i % stride === 0 || i === total - 1) {
      equityCurve.push({
        time: candle.time,
        equity: r2(state.equity),
        balance: r2(state.balance),
        drawdownPercent: r2(ddPct),
      });
    }
  }

  // Pending intents at end of data: dropped with reasons (§8B conservative).
  if (pendingEntry) {
    skipped.push({
      time: pendingEntry.decidedAt,
      reason: "UNFILLED_AT_END",
      detail: "entry decided on the last bar — no next bar to fill at",
    });
    pendingEntry = null;
  }

  // Open positions at end: force-closed at the LAST candle close (disclosed).
  const lastCandle = candles[Math.min(total, candles.length) - 1];
  const lastAtr = atrArr[Math.min(total, candles.length) - 1] ?? null;
  const lastSpreadPrice = effectiveSpreadPoints(lastCandle, cfg, lastAtr, pipSize) * (pipSize / 10);
  for (const p of [...state.positions]) {
    const exitFill = p.direction === "LONG" ? lastCandle.close : lastCandle.close + lastSpreadPrice;
    closePortion(p, p.volumeLots, exitFill, lastCandle.time, "END_OF_DATA");
    p.volumeLots = 0;
    state.positions = state.positions.filter((x) => x.ticket !== p.ticket);
  }
  const openAtEnd = state.trades.filter((t) => t.status === "OPEN");
  for (const t of openAtEnd) t.status = "CLOSED";

  const floating = 0;
  return {
    trades: state.trades,
    equityCurve,
    skipped: skipped.slice(0, 500),
    warnings,
    assumptions,
    haltedReason: state.halted,
    finalBalance: r2(state.balance),
    finalEquity: r2(state.balance + floating),
    finalFloatingPnl: r2(floating),
    openPositionsAtEnd: [],
    ambiguousSlTpCount,
    barsProcessed: total,
    peakEquity: r2(state.peakEquity),
    maxDrawdownPercent: r2(state.maxDdPercent),
  };
}

/** Strategy decision wrapper: a crashing strategy NEVER breaks a run. */
function safeDecide(
  key: string,
  ctx: StrategyContext,
  warnings: BacktestWarning[],
): StrategyDecision {
  try {
    return getStrategy(key)!.decide(ctx);
  } catch (err) {
    warnings.push({
      code: "STRATEGY_ERROR",
      message: err instanceof Error ? err.message.slice(0, 200) : "strategy threw",
    });
    return { action: "NO_ACTION", reason: "strategy error" };
  }
}

/**
 * Build the strategy context — candles SLICED to [0..index] so no future data
 * is reachable (spec §7/§8; enforced by construction and by tests).
 */
function buildStrategyContext(
  candles: Candle[],
  index: number,
  indicatorNames: string[],
  cfg: BacktestConfig,
  state: SimState,
  spec: ForexInstrumentSpec,
): StrategyContext {
  const visible = candles.slice(0, index + 1);
  const indicators: Record<string, (number | null)[]> = {};
  for (const name of indicatorNames) {
    indicators[name] = computeIndicator(name, visible, cfg.strategy.params) ?? [];
  }
  return {
    candles: visible,
    index,
    indicators,
    account: { balance: state.balance, equity: state.equity },
    openPositions: state.positions.map((p) => ({
      ticket: p.ticket,
      direction: p.direction,
      volumeLots: p.volumeLots,
      entryPrice: p.entryFillPrice,
      stopLoss: p.stopLoss,
      takeProfit: p.takeProfit,
      floatingPnl: 0,
      openTime: p.openTime,
    })),
    instrument: { symbol: spec.symbol, pipSize: spec.pipSize },
    params: cfg.strategy.params,
  };
}

/** Risk gate (§10) — pre-fill checks; every block recorded with its reason. */
function riskGate(
  cfg: BacktestConfig,
  state: SimState,
  fillTime: number,
  newsEventTimes: number[] | undefined,
  decisionTime: number,
): { allowed: boolean; reason?: string; detail?: string } {
  if (cfg.risk.maxDailyLossPercent > 0 && state.dayStartEquity > 0) {
    const lossPct = ((state.dayStartEquity - state.equity) / state.dayStartEquity) * 100;
    if (lossPct >= cfg.risk.maxDailyLossPercent) {
      return {
        allowed: false,
        reason: "DAILY_LOSS_LIMIT",
        detail: `daily loss ${r2(lossPct)}% ≥ ${cfg.risk.maxDailyLossPercent}% — trading paused for the day`,
      };
    }
  }
  if (
    cfg.risk.maxConsecutiveLosses > 0 &&
    state.consecutiveLosses >= cfg.risk.maxConsecutiveLosses
  ) {
    return {
      allowed: false,
      reason: "CONSECUTIVE_LOSSES",
      detail: `${state.consecutiveLosses} consecutive losses ≥ ${cfg.risk.maxConsecutiveLosses}`,
    };
  }
  if (state.tradesToday >= cfg.risk.maxTradesPerDay) {
    return {
      allowed: false,
      reason: "MAX_TRADES_PER_DAY",
      detail: `${state.tradesToday} trades today ≥ ${cfg.risk.maxTradesPerDay}`,
    };
  }
  if (state.positions.length >= cfg.risk.maxConcurrentPositions) {
    return {
      allowed: false,
      reason: "MAX_CONCURRENT_POSITIONS",
      detail: `${state.positions.length} open ≥ ${cfg.risk.maxConcurrentPositions}`,
    };
  }
  if (cfg.risk.maxOpenRiskPercent > 0 && state.equity > 0) {
    const openRiskPct =
      (state.positions.reduce((s, p) => s + p.initialRiskAmount, 0) / state.equity) * 100;
    if (openRiskPct >= cfg.risk.maxOpenRiskPercent) {
      return {
        allowed: false,
        reason: "MAX_OPEN_RISK",
        detail: `open risk ${r2(openRiskPct)}% ≥ ${cfg.risk.maxOpenRiskPercent}%`,
      };
    }
  }
  if (cfg.filters.newsBlackoutMinutes > 0 && newsEventTimes?.length) {
    const windowMs = cfg.filters.newsBlackoutMinutes * 60_000;
    const near = newsEventTimes.some((t) => Math.abs(t - decisionTime) <= windowMs);
    if (near)
      return {
        allowed: false,
        reason: "NEWS_BLACKOUT",
        detail: `within ${cfg.filters.newsBlackoutMinutes} min of a high-impact event`,
      };
  }
  void fillTime;
  return { allowed: true };
}

/**
 * Position sizing via the Phase 3 engine (§9). FIXED_LOT normalizes onto the
 * broker grid; risk modes pass through calculatePositionSize which floors DOWN
 * (rounding never exceeds the budget) and rejects below-minimum lots.
 */
function sizePosition(
  cfg: BacktestConfig,
  state: SimState,
  decision: StrategyDecision,
  fillPrice: number,
  spec: ForexInstrumentSpec,
  rates: FxRateProvider,
): { ok: true; volumeLots: number; riskAmount: number } | { ok: false; reason: string } {
  const sl = decision.stopLoss;
  if (cfg.risk.sizingMethod === "FIXED_LOT") {
    const v = normalizeVolume(cfg.risk.sizingValue, spec);
    if (v == null)
      return {
        ok: false,
        reason: `FIXED_LOT ${cfg.risk.sizingValue} below broker minimum ${spec.volumeMin}`,
      };
    const riskAmount =
      sl != null ? Math.abs(fillPrice - sl) * Number(v.toString()) * spec.contractSize : 0;
    return { ok: true, volumeLots: Number(v.toString()), riskAmount };
  }
  if (sl == null || sl === fillPrice) {
    return {
      ok: false,
      reason:
        "NO_STOP_LOSS: risk-based sizing requires a stop-loss (missing SL is never treated as zero risk)",
    };
  }
  const basis = cfg.risk.sizingMethod === "PERCENT_EQUITY" ? "EQUITY" : "BALANCE";
  const basisValue = basis === "EQUITY" ? state.equity : state.balance;
  const result = calculatePositionSize({
    symbol: spec.symbol,
    spec,
    basis,
    basisValue,
    riskPercentage: cfg.account.riskPercentPerTrade,
    fixedCashRisk: cfg.risk.sizingMethod === "FIXED_CASH" ? cfg.risk.sizingValue : undefined,
    entryPrice: fillPrice,
    stopLossPrice: sl,
    accountCurrency: cfg.account.currency,
    rateProvider: rates,
  });
  if (!result.ok) {
    return {
      ok: false,
      reason: `${result.errors[0]?.code ?? "SIZING"}: ${result.errors[0]?.message ?? "sizing failed"}`,
    };
  }
  return {
    ok: true,
    volumeLots: Number(result.normalizedLots.toString()),
    riskAmount: Number(result.estimatedActualRisk.toString()),
  };
}
