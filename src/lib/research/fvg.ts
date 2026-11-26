/**
 * Phase 12 — FVG engine (spec §9).
 *
 * Definition (documented, §9): a 3-bar pattern where bar[i-1] and bar[i+1]
 * leave an uncovered range: bullish FVG when candles[i+1].low > candles[i-1].high
 * (gap = [candles[i-1].high, candles[i+1].low]); bearish FVG mirrored.
 * Fill/invalidation status is computed ONLY from candles ≤ endIndex — blind
 * replay never sees future fills or invalidations (§9), and re-analysis at a
 * later index NEVER changes history before it (no repainting).
 */
import type { Candle, FairValueGapExt, FvgConfig } from "./types";
import { DEFAULT_FVG_CONFIG } from "./types";

export function detectFvgs(
  candles: Candle[],
  endIndex: number,
  pipSize: number,
  config: Partial<FvgConfig> = {},
): FairValueGapExt[] {
  const cfg: FvgConfig = { ...DEFAULT_FVG_CONFIG, ...config };
  const minGap = cfg.minGapPoints * pipSize;
  const end = Math.min(endIndex, candles.length - 1);
  const gaps: FairValueGapExt[] = [];
  for (let i = 1; i <= end - 1; i++) {
    const a = candles[i - 1];
    const c = candles[i + 1];
    // Bullish: gap between bar1 high and bar3 low (price accelerated UP).
    if (c.low > a.high) {
      const top = c.low;
      const bottom = a.high;
      if (top - bottom >= minGap) {
        gaps.push(
          finalize(
            {
              index: i,
              formedTime: candles[i].time,
              direction: "LONG",
              top,
              bottom,
              midpoint: (top + bottom) / 2,
              sizePoints: Math.round(((top - bottom) / pipSize) * 10) / 10,
              status: "UNFILLED",
              filledRatio: 0,
            },
            candles,
            end,
            cfg,
          ),
        );
      }
    }
    // Bearish: gap between bar1 low and bar3 high (price accelerated DOWN).
    if (c.high < a.low) {
      const top = a.low;
      const bottom = c.high;
      if (top - bottom >= minGap) {
        gaps.push(
          finalize(
            {
              index: i,
              formedTime: candles[i].time,
              direction: "SHORT",
              top,
              bottom,
              midpoint: (top + bottom) / 2,
              sizePoints: Math.round(((top - bottom) / pipSize) * 10) / 10,
              status: "UNFILLED",
              filledRatio: 0,
            },
            candles,
            end,
            cfg,
          ),
        );
      }
    }
  }
  return gaps.slice(-cfg.maxGaps);
}

/** Compute fill/invalidation status STRICTLY from candles ≤ endIndex. */
function finalize(
  gap: FairValueGapExt,
  candles: Candle[],
  end: number,
  cfg: FvgConfig,
): FairValueGapExt {
  const g = { ...gap };
  const gapSize = g.top - g.bottom;
  const target = cfg.fillDefinition === "MIDPOINT_TOUCH" ? g.midpoint : g.bottom; // LONG gap fills fully at bottom
  for (let i = g.index + 2; i <= end; i++) {
    const c = candles[i];
    // Trade-back into the gap (from above for bullish gaps).
    const entered = c.low <= g.top && c.high >= g.bottom;
    if (entered && g.firstTouchTime == null) g.firstTouchTime = c.time;
    if (entered) {
      if (cfg.fillDefinition === "MIDPOINT_TOUCH") {
        g.filledRatio = Math.min(
          1,
          Math.max(
            g.filledRatio,
            (g.top - Math.max(c.low, g.bottom)) / gapSize + (c.low <= g.bottom ? 1 : 0),
          ),
        );
        g.filledRatio = Math.min(1, (g.top - Math.max(Math.min(c.low, g.top), g.bottom)) / gapSize);
      } else {
        g.filledRatio = Math.min(1, (g.top - Math.max(Math.min(c.low, g.top), g.bottom)) / gapSize);
      }
      const filled =
        cfg.fillDefinition === "MIDPOINT_TOUCH" ? c.low <= g.midpoint : c.low <= g.bottom;
      if (filled && g.status !== "FILLED") {
        g.status = "FILLED";
        g.filledTime = c.time;
        continue;
      }
      if (g.status === "UNFILLED" && entered && c.low < g.top) g.status = "PARTIAL";
    }
    // Invalidation: a CLOSE beyond the far boundary (bullish gap → close below bottom).
    if (g.direction === "LONG" && c.close < g.bottom && g.status !== "INVALIDATED") {
      g.status = "INVALIDATED";
      g.invalidatedTime = c.time;
    }
    if (g.direction === "SHORT" && c.close > g.top && g.status !== "INVALIDATED") {
      g.status = "INVALIDATED";
      g.invalidatedTime = c.time;
    }
  }
  // Ratios for unfilled-but-touched gaps.
  if (g.status === "UNFILLED" && g.firstTouchTime != null) g.status = "PARTIAL";
  if (g.status === "FILLED") g.filledRatio = 1;
  return g;
}
