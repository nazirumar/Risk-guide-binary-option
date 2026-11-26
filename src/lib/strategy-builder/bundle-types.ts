/**
 * Phase 13 — Shared type re-exports for the strategy-builder engine.
 * Thin re-export layer: the builder NEVER redefines analysis primitives; it
 * consumes the exact types of the verified Phase 11/12 engines.
 */
import type { Candle, Timeframe } from "@/lib/backtesting/types";
import type {
  StructureAnalysis,
  LiquidityAnalysis,
  FairValueGapExt,
  OrderBlockExt,
  SessionWindow,
} from "@/lib/research/types";

export type {
  Candle,
  Timeframe,
  StructureAnalysis,
  LiquidityAnalysis,
  FairValueGapExt,
  OrderBlockExt,
  SessionWindow,
};
export type IndicatorSet = Record<string, (number | null)[]>;
