import type { Candle } from "@/lib/backtesting/types";
import {
  analyzeLiquidity,
  analyzeStructure,
  buildDealingRange,
  detectFvgs,
  detectOrderBlocks,
  swingAnchors,
} from "@/lib/research";
import type { ScannerDirection, ScannerEvidence } from "@/lib/scanner/types";

/**
 * Phase 17 — as-of research evidence built ONLY from completed candles.
 *
 * Every underlying engine receives an explicit endIndex; nothing is inferred
 * from the forming candle. Levels are copied from detected swings, FVGs, order
 * blocks and liquidity levels — the scanner never invents a price.
 */
export interface ScannerResearchResult {
  evidence: ScannerEvidence[];
  levels: {
    entryZone: { low: number; high: number } | null;
    stopLoss: number | null;
    takeProfits: number[];
  };
  regime: string;
  rangePosition: number | null;
  engine: string;
}

export function analyzeScannerResearch(args: {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  endIndex: number;
  pipSize: number;
  direction: ScannerDirection;
  observedAt: string;
}): ScannerResearchResult {
  const { candles, endIndex, pipSize, symbol, timeframe, observedAt, direction } = args;
  const evidence: ScannerEvidence[] = [];
  if (candles.length === 0 || endIndex < 0) {
    return {
      evidence,
      levels: { entryZone: null, stopLoss: null, takeProfits: [] },
      regime: "UNDEFINED",
      rangePosition: null,
      engine: "research-v1",
    };
  }

  const price = candles[endIndex].close;
  const source = (engine: string) => `research:${engine}`;
  const push = (item: ScannerEvidence) => evidence.push(item);

  const structure = analyzeStructure(candles, endIndex);
  for (const event of structure.events.slice(-5)) {
    const aligned = event.direction === direction;
    push({
      category: "STRUCTURE",
      code: event.kind,
      label: `${event.kind} (${event.direction})`,
      status: aligned ? "PASS" : "CONFLICT",
      detail: `Structure break at ${event.level.toFixed(5)}`,
      source: source("structure"),
      timeframe,
      observedAt,
      level: event.level,
      timestamp: candles[event.index]?.time,
      required: false,
    });
  }
  for (const swing of structure.swings.slice(-4)) {
    if (!swing.label) continue;
    const bullish = swing.label === "HH" || swing.label === "HL";
    const aligned = direction === "LONG" ? bullish : direction === "SHORT" ? !bullish : false;
    push({
      category: "STRUCTURE",
      code: swing.label,
      label: `Confirmed ${swing.label} swing`,
      status: aligned ? "PASS" : "CONFLICT",
      detail: `Swing ${swing.kind} at ${swing.price.toFixed(5)}`,
      source: source("structure"),
      timeframe,
      observedAt,
      level: swing.price,
      timestamp: swing.time,
      required: false,
    });
  }

  const liquidity = analyzeLiquidity(candles, endIndex, pipSize);
  for (const level of liquidity.levels.slice(-6)) {
    const targetForDirection =
      direction === "LONG"
        ? level.side === "BUY"
        : direction === "SHORT"
          ? level.side === "SELL"
          : false;
    push({
      category: "LIQUIDITY",
      code: level.key,
      label: level.label,
      status: level.swept && targetForDirection ? "PASS" : level.swept ? "CONFLICT" : "PENDING",
      detail: `${level.side}-side liquidity at ${level.price.toFixed(5)}${level.swept ? " (swept as of this candle)" : ""}`,
      source: source("liquidity"),
      timeframe,
      observedAt,
      level: level.price,
      timestamp: level.sweptTime,
      required: false,
    });
  }

  const fvgs = detectFvgs(candles, endIndex, pipSize);
  for (const gap of fvgs.slice(-4)) {
    const aligned = gap.direction === direction;
    const status =
      gap.status === "INVALIDATED"
        ? "FAIL"
        : aligned && (gap.status === "UNFILLED" || gap.status === "PARTIAL")
          ? "PASS"
          : aligned
            ? "PENDING"
            : "CONFLICT";
    push({
      category: "ENTRY",
      code: `FVG_${gap.direction}_${gap.status}`,
      label: `${gap.direction} FVG (${gap.status.toLowerCase()})`,
      status,
      detail: `Gap ${gap.bottom.toFixed(5)}–${gap.top.toFixed(5)}`,
      source: source("fvg"),
      timeframe,
      observedAt,
      level: gap.midpoint,
      timestamp: gap.formedTime,
      required: false,
    });
  }

  const blocks = detectOrderBlocks(candles, endIndex);
  for (const block of blocks.slice(-4)) {
    const aligned =
      direction === "LONG"
        ? block.kind === "BULLISH"
        : direction === "SHORT"
          ? block.kind === "BEARISH"
          : false;
    push({
      category: "ENTRY",
      code: `OB_${block.kind}_${block.status}`,
      label: `${block.kind} order block (${block.status.toLowerCase()}${block.isBreaker ? ", breaker" : ""})`,
      status:
        block.status === "INVALIDATED"
          ? "FAIL"
          : aligned && block.status === "ACTIVE"
            ? "PASS"
            : aligned
              ? "PENDING"
              : "CONFLICT",
      detail: block.rule,
      source: source("order-blocks"),
      timeframe,
      observedAt,
      level: (block.top + block.bottom) / 2,
      timestamp: block.formedTime,
      required: false,
    });
  }

  const anchors = swingAnchors(candles, endIndex);
  const highAnchor = [...anchors].reverse().find((a) => a.price >= price);
  const lowAnchor = [...anchors].reverse().find((a) => a.price <= price);
  let rangePosition: number | null = null;
  if (highAnchor && lowAnchor) {
    const range = buildDealingRange(highAnchor, lowAnchor, price, true);
    rangePosition = range.position;
    const inDiscount = direction === "LONG" && (range.position ?? 1) <= 0.5;
    const inPremium = direction === "SHORT" && (range.position ?? 0) >= 0.5;
    push({
      category: "HTF_BIAS",
      code: inDiscount ? "DISCOUNT_ENTRY" : inPremium ? "PREMIUM_ENTRY" : "RANGE_POSITION",
      label: `Dealing-range position ${range.position ?? "unknown"}`,
      status: inDiscount || inPremium ? "PASS" : "CONFLICT",
      detail: `Range ${range.low.price.toFixed(5)}–${range.high.price.toFixed(5)}; equilibrium ${range.equilibrium.toFixed(5)}`,
      source: source("dealing-range"),
      timeframe,
      observedAt,
      level: range.equilibrium,
      timestamp: range.high.time,
      required: false,
    });
  }

  // Levels come only from detected structures. An absent level stays null.
  const alignedFvg = [...fvgs]
    .filter((g) => g.direction === direction && (g.status === "UNFILLED" || g.status === "PARTIAL"))
    .sort((a, b) => Math.abs(a.midpoint - price) - Math.abs(b.midpoint - price))[0];
  const confirmedLows = structure.swings.filter((s) => s.kind === "LOW" && s.price < price);
  const confirmedHighs = structure.swings.filter((s) => s.kind === "HIGH" && s.price > price);

  let entryZone: { low: number; high: number } | null = null;
  let stopLoss: number | null = null;
  if (alignedFvg) {
    entryZone = { low: alignedFvg.bottom, high: alignedFvg.top };
    stopLoss =
      direction === "LONG"
        ? ([...confirmedLows].pop()?.price ?? null)
        : ([...confirmedHighs].pop()?.price ?? null);
  } else if (highAnchor && lowAnchor) {
    const range = buildDealingRange(highAnchor, lowAnchor, price, true);
    entryZone =
      direction === "LONG"
        ? { low: range.low.price, high: range.equilibrium }
        : direction === "SHORT"
          ? { low: range.equilibrium, high: range.high.price }
          : null;
    stopLoss =
      direction === "LONG" ? lowAnchor.price : direction === "SHORT" ? highAnchor.price : null;
  }

  if (entryZone && stopLoss != null) {
    const validStop =
      direction === "LONG"
        ? stopLoss < entryZone.low
        : direction === "SHORT"
          ? stopLoss > entryZone.high
          : false;
    if (!validStop) stopLoss = null;
  }

  const takeProfits: number[] = [];
  if (entryZone) {
    const side = direction === "LONG" ? "BUY" : direction === "SHORT" ? "SELL" : null;
    for (const level of liquidity.levels) {
      if (level.side !== side) continue;
      const beyond =
        direction === "LONG" ? level.price > entryZone.high : level.price < entryZone.low;
      if (beyond) takeProfits.push(level.price);
      if (takeProfits.length >= 2) break;
    }
  }

  return {
    evidence,
    levels: { entryZone, stopLoss, takeProfits: [...new Set(takeProfits)].slice(0, 2) },
    regime: structure.regime,
    rangePosition,
    engine: "research-v1",
  };
}

export function researchEvidenceForSymbol(symbol: string): string {
  return `research:${symbol}`;
}
