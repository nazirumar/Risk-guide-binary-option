/**
 * Phase 12 — Order block & breaker engine (spec §10).
 *
 * Definition (documented, configurable — order blocks are NOT universally
 * defined, §10): the last opposite-color candle before a displacement impulse
 * that breaks structure. Bullish OB = last down candle before an UP break
 * (zone = candle range); bearish mirrored. A block that is later mitigated
 * and then fully traded through can flip into a BREAKER (configurable).
 * Statuses (ACTIVE / MITIGATED / INVALIDATED) are computed ONLY from candles
 * ≤ endIndex — blind replay never sees future mitigation (§10).
 */
import type { Candle, OrderBlockConfig, OrderBlockExt } from "./types";
import { DEFAULT_ORDER_BLOCK_CONFIG } from "./types";
import { structureEventsAsOf } from "./structure";

export function detectOrderBlocks(
  candles: Candle[],
  endIndex: number,
  config: Partial<OrderBlockConfig> = {},
): OrderBlockExt[] {
  const cfg: OrderBlockConfig = { ...DEFAULT_ORDER_BLOCK_CONFIG, ...config };
  const end = Math.min(endIndex, candles.length - 1);
  const events = structureEventsAsOf(candles, end, cfg.strength);
  const atr = computeAtr(candles, end, 14);
  const blocks: OrderBlockExt[] = [];
  for (const ev of events) {
    // Walk back to the last opposite-color candle before the breaking bar.
    for (let i = ev.index - 1; i >= Math.max(0, ev.index - 12); i--) {
      const c = candles[i];
      const bullish = c.close >= c.open;
      const opposite = ev.direction === "LONG" ? !bullish : bullish;
      if (!opposite) continue;
      // Displacement check: impulse (break bar close vs block) relative to ATR.
      const impulse = Math.abs(candles[ev.index].close - c.close);
      const disp = atr > 0 ? impulse / atr : null;
      if (cfg.requireDisplacement && disp != null && disp < cfg.minDisplacementAtr) break; // no valid OB for this event
      const block: OrderBlockExt = {
        index: i,
        formedTime: c.time,
        kind: ev.direction === "LONG" ? "BULLISH" : "BEARISH",
        top: ev.direction === "LONG" ? Math.max(c.open, c.close) : c.high,
        bottom: ev.direction === "LONG" ? c.low : Math.min(c.open, c.close),
        rule: cfg.requireDisplacement
          ? `Last ${ev.direction === "LONG" ? "down" : "up"} candle before a structure break with displacement ≥ ${cfg.minDisplacementAtr}× ATR`
          : `Last ${ev.direction === "LONG" ? "down" : "up"} candle before a structure break (no displacement filter)`,
        structureEvent: { index: ev.index, kind: ev.kind },
        displacementAtrMultiple: disp != null ? Math.round(disp * 100) / 100 : null,
        status: "ACTIVE",
        isBreaker: false,
      };
      blocks.push(...statusesAsOf(block, candles, end, cfg));
      break;
    }
  }
  return blocks.slice(-cfg.maxBlocks);
}

/** Mitigation/invalidation status STRICTLY from candles ≤ endIndex (§10). */
function statusesAsOf(
  block: OrderBlockExt,
  candles: Candle[],
  end: number,
  cfg: OrderBlockConfig,
): OrderBlockExt[] {
  const b = { ...block };
  for (let i = b.index + 1; i <= end; i++) {
    const c = candles[i];
    const tradedInto = c.high >= b.bottom && c.low <= b.top;
    if (b.status === "ACTIVE" && tradedInto) {
      b.status = "MITIGATED";
      b.mitigatedTime = c.time;
    }
    // Invalidation: CLOSE beyond the far boundary (bullish → close below bottom).
    const invalidated =
      (b.kind === "BULLISH" && c.close < b.bottom) || (b.kind === "BEARISH" && c.close > b.top);
    if (invalidated && b.status !== "INVALIDATED") {
      if (cfg.breakerMode) {
        // Mitigated-then-invalidated block flips polarity into a BREAKER.
        b.isBreaker = true;
        b.invalidatedTime = c.time;
        // Keep the block visible as a breaker with flipped bias.
        b.kind = b.kind === "BULLISH" ? "BEARISH" : "BULLISH";
        b.status = "ACTIVE";
        return [b];
      }
      b.status = "INVALIDATED";
      b.invalidatedTime = c.time;
      return [b];
    }
  }
  return [b];
}

/** Local ATR (Wilder) for displacement scaling — bounded, deterministic. */
function computeAtr(candles: Candle[], end: number, period: number): number {
  const start = Math.max(1, end - period * 3);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= end; i++) {
    const prevClose = candles[i - 1].close;
    sum += Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose),
    );
    n++;
  }
  return n > 0 ? sum / n : 0;
}
