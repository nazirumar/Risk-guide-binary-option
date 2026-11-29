import { db } from "@/lib/db";
import { MarketDataService, loadServiceOptions } from "@/lib/market-data/service";
import { timeframeMinutes, type Candle, type Timeframe } from "@/lib/market-data/timeframes";
import { validateCandles } from "@/lib/market-data/quality";
import type { ScannerDataStatus } from "@/lib/scanner/types";

export interface CompletedCandlesResult {
  candles: Candle[];
  status: ScannerDataStatus;
  endIndex: number;
}

function toIso(value: number | Date | null | undefined): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function isUsableQuality(status: string | null | undefined): boolean {
  return status !== "INVALID" && status !== "INSUFFICIENT_DATA";
}

export function completedCandleEnd(now: Date, tf: Timeframe): Date {
  const ms = timeframeMinutes(tf) * 60_000;
  const endMs = Math.floor(now.getTime() / ms) * ms - ms;
  return new Date(Math.max(0, endMs));
}

export async function loadCompletedCandles(args: {
  symbol: string;
  timeframe: Timeframe;
  now: Date;
  lookbackBars?: number;
}): Promise<CompletedCandlesResult> {
  const { symbol, timeframe, now } = args;
  const lookbackBars = Math.max(60, Math.min(500, args.lookbackBars ?? 300));
  const end = completedCandleEnd(now, timeframe);
  const start = new Date(end.getTime() - timeframeMinutes(timeframe) * 60_000 * lookbackBars);
  const service = new MarketDataService(await loadServiceOptions());

  const envelope = await service.getCandles(symbol, timeframe, start, end);
  if ("error" in envelope) {
    return {
      candles: [],
      endIndex: -1,
      status: {
        symbol,
        timeframe,
        provider: "UNIFIED_STORE",
        freshness: "UNKNOWN",
        quality: "INSUFFICIENT_DATA",
        completeCandle: null,
        stalenessWarning: envelope.error,
        newestCandleAt: null,
        candles: 0,
        usable: false,
        reason: envelope.error,
      },
    };
  }

  // No live fetcher was passed; this is store-only. Enforce completed-candle boundary.
  const completed = envelope.data
    .filter((c) => c.time.getTime() <= end.getTime())
    .sort((a, b) => a.time.getTime() - b.time.getTime());

  const quality = validateCandles(completed, timeframe);
  const newest = completed.length > 0 ? completed[completed.length - 1].time : null;
  const freshness = envelope.meta.freshness ?? "UNKNOWN";
  const stale = freshness === "STALE" || freshness === "DISCONNECTED";
  const usable =
    completed.length >= 60 &&
    !stale &&
    isUsableQuality(quality.status) &&
    envelope.meta.completeCandle !== false;

  const reasonParts: string[] = [];
  if (completed.length < 60) reasonParts.push("INSUFFICIENT_CANDLES");
  if (stale) reasonParts.push(`STALE:${freshness}`);
  if (!isUsableQuality(quality.status)) reasonParts.push(`QUALITY:${quality.status}`);
  if (envelope.meta.completeCandle === false) reasonParts.push("INCOMPLETE_CANDLE");

  return {
    candles: completed,
    endIndex: Math.max(-1, completed.length - 1),
    status: {
      symbol,
      timeframe,
      provider: envelope.provider,
      freshness,
      quality: quality.status,
      completeCandle: envelope.meta.completeCandle ?? true,
      stalenessWarning:
        envelope.meta.stalenessWarning ?? (stale ? `Data is ${freshness.toLowerCase()}` : null),
      newestCandleAt: toIso(newest),
      candles: completed.length,
      usable,
      reason: reasonParts.length > 0 ? reasonParts.join(";") : undefined,
    },
  };
}

export async function loadScannerMarketData(args: {
  symbol: string;
  timeframes: Timeframe[];
  now: Date;
}): Promise<{
  byTimeframe: Record<string, CompletedCandlesResult>;
  statuses: ScannerDataStatus[];
}> {
  const byTimeframe: Record<string, CompletedCandlesResult> = {};
  const statuses: ScannerDataStatus[] = [];
  for (const tf of args.timeframes) {
    const res = await loadCompletedCandles({ symbol: args.symbol, timeframe: tf, now: args.now });
    byTimeframe[tf] = res;
    statuses.push(res.status);
  }
  return { byTimeframe, statuses };
}
