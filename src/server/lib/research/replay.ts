/**
 * Phase 12 — Replay session persistence & blind-safe data access (§17/§20).
 *
 * THE BLIND RULE (server-enforced): every read returns candles and analysis
 * computed from `[windowStart..currentIndex]` ONLY. Future candles never leave
 * the server through any research API — frontend hiding is never the only
 * protection (§20). Sessions reference datasets by id + snapshot so a deleted
 * dataset leaves the session explainable rather than silently broken (§17).
 */
import { db } from "@/lib/db";
import type { Candle, Timeframe } from "@/lib/research/types";
import { MAX_CANDLES_PER_DATASET } from "@/server/lib/backtesting/datasets";

const MAX_WINDOW = 600;

export interface ReplayWindowState {
  ok: boolean;
  message?: string;
  session?: {
    id: string;
    name: string;
    mode: string;
    startIndex: number;
    currentIndex: number;
    totalCandles: number;
    replaySpeed: number;
    strategyKey: string | null;
    strategyParams: Record<string, unknown> | null;
    dataset: { id: string; symbol: string; timeframe: string; available: boolean };
  };
  candles: Candle[];
  /** Index of the first candle in `candles` within the dataset window. */
  windowStartIndex: number;
}

/** Load candles for a dataset (ownership-checked) as an ordered array. */
export async function loadDatasetCandles(
  userId: string,
  datasetId: string,
  maxCandles = 60_000,
): Promise<{
  ok: boolean;
  message?: string;
  candles: Candle[];
  symbol?: string;
  timeframe?: Timeframe;
}> {
  const dataset = await db.backtestDataset.findFirst({
    where: { id: datasetId, userId, archived: false },
  });
  if (!dataset) return { ok: false, message: "Dataset not found (or not yours).", candles: [] };
  const rows = await db.backtestCandle.findMany({
    where: { datasetId: dataset.id },
    orderBy: { time: "asc" },
    take: Math.min(maxCandles, MAX_CANDLES_PER_DATASET),
  });
  const candles: Candle[] = rows.map((r) => ({
    time: r.time.getTime(),
    open: Number(r.open.toString()),
    high: Number(r.high.toString()),
    low: Number(r.low.toString()),
    close: Number(r.close.toString()),
    tickVolume: r.tickVolume,
    realVolume: r.realVolume,
    spread: r.spread,
  }));
  return { ok: true, candles, symbol: dataset.symbol, timeframe: dataset.timeframe as Timeframe };
}

/**
 * Blind-safe window slice: returns candles `[max(0, endIndex−window+1)..endIndex]`
 * where `endIndex` is CLAMPED to the session's currentIndex in blind modes.
 */
export function sliceWindow(
  candles: Candle[],
  endIndex: number,
  window = 220,
  maxIndex = Number.MAX_SAFE_INTEGER,
): { candles: Candle[]; windowStartIndex: number; endIndex: number } {
  const clamped = Math.max(0, Math.min(endIndex, maxIndex, candles.length - 1));
  const start = Math.max(0, clamped - window + 1);
  return { candles: candles.slice(start, clamped + 1), windowStartIndex: start, endIndex: clamped };
}

export async function createReplaySession(args: {
  userId: string;
  name: string;
  datasetId: string;
  mode: string;
  startIndex: number;
  replaySpeed: number;
  strategyKey?: string;
  strategyParams?: Record<string, unknown>;
  windowStart?: string;
  windowEnd?: string;
}): Promise<{ ok: boolean; message: string; sessionId?: string }> {
  const loaded = await loadDatasetCandles(args.userId, args.datasetId, 60_000);
  if (!loaded.ok) return { ok: false, message: loaded.message ?? "Dataset unavailable." };
  const startIndex = Math.max(0, Math.min(args.startIndex, loaded.candles.length - 1));
  const session = await db.researchSession.create({
    data: {
      userId: args.userId,
      name: args.name,
      datasetId: args.datasetId,
      datasetSymbol: loaded.symbol!,
      datasetTimeframe: loaded.timeframe!,
      mode: args.mode,
      startIndex,
      currentIndex: startIndex,
      totalCandles: loaded.candles.length,
      replaySpeed: args.replaySpeed,
      strategyKey: args.strategyKey ?? null,
      strategyParams: args.strategyParams ? JSON.parse(JSON.stringify(args.strategyParams)) : null,
      windowStart: args.windowStart ? new Date(args.windowStart) : null,
      windowEnd: args.windowEnd ? new Date(args.windowEnd) : null,
    },
  });
  return { ok: true, message: "Session created.", sessionId: session.id };
}

/** Deterministic state restoration (§17): session + window at currentIndex. */
export async function getSessionState(
  userId: string,
  sessionId: string,
  window = MAX_WINDOW,
): Promise<ReplayWindowState> {
  const session = await db.researchSession.findFirst({ where: { id: sessionId, userId } });
  if (!session)
    return {
      ok: false,
      message: "Replay session not found (or not yours).",
      candles: [],
      windowStartIndex: 0,
    };
  const dataset = await db.backtestDataset.findFirst({ where: { id: session.datasetId } });
  const datasetAvailable = dataset != null && !dataset.archived;
  if (!datasetAvailable) {
    return {
      ok: false,
      message: `Dataset "${session.datasetSymbol} ${session.datasetTimeframe}" (id ${session.datasetId}) is no longer available — replay cannot be reproduced. Drawings, notes and simulated trades are preserved.`,
      session: {
        id: session.id,
        name: session.name,
        mode: session.mode,
        startIndex: session.startIndex,
        currentIndex: session.currentIndex,
        totalCandles: session.totalCandles,
        replaySpeed: session.replaySpeed,
        strategyKey: session.strategyKey,
        strategyParams: (session.strategyParams as Record<string, unknown> | null) ?? null,
        dataset: {
          id: session.datasetId,
          symbol: session.datasetSymbol,
          timeframe: session.datasetTimeframe,
          available: false,
        },
      },
      candles: [],
      windowStartIndex: 0,
    };
  }
  const loaded = await loadDatasetCandles(userId, session.datasetId);
  if (!loaded.ok) return { ok: false, message: loaded.message, candles: [], windowStartIndex: 0 };
  const maxIndex = session.mode === "BLIND" ? session.currentIndex : Number.MAX_SAFE_INTEGER;
  const startIdx = Math.max(0, Math.min(session.currentIndex, loaded.candles.length - 1));
  const sliced = sliceWindow(loaded.candles, startIdx, window, maxIndex);
  return {
    ok: true,
    session: {
      id: session.id,
      name: session.name,
      mode: session.mode,
      startIndex: session.startIndex,
      currentIndex: session.currentIndex,
      totalCandles: session.totalCandles,
      replaySpeed: session.replaySpeed,
      strategyKey: session.strategyKey,
      strategyParams: (session.strategyParams as Record<string, unknown> | null) ?? null,
      dataset: {
        id: session.datasetId,
        symbol: session.datasetSymbol,
        timeframe: session.datasetTimeframe,
        available: true,
      },
    },
    candles: sliced.candles,
    windowStartIndex: sliced.windowStartIndex,
  };
}

export { MAX_WINDOW };
