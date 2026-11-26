/**
 * Phase 16 — Provider adapters (§5) over the verified infrastructure.
 *  - MT5: reads the Phase 6 local-agent tables (STRICTLY read-only; no broker
 *    execution anywhere) with timestamp normalization to UTC.
 *  - Deriv / TwelveData: wrap the VERIFIED Phase 26 classes (no new API
 *    claims — capability metadata mirrors what those classes actually do).
 *  - CSV: serves imported batches from the unified store.
 * Worker-only providers are constructed exclusively inside the worker.
 */
import { db } from "@/lib/db";
import type { Candle, Timeframe } from "./timeframes";
import type { CanonicalInstrument } from "./instruments";
import { mapBrokerSymbol } from "./instruments";

export interface AdapterFetchResult {
  candles: Candle[];
  sourceSymbol: string;
  providerId: string;
}

/**
 * MT5 adapter — reads Phase 6 `Mt5Candle` rows for a broker symbol. MT5 data
 * is the broker's own feed (best for the user's execution broker); timestamps
 * are stored UTC by the Phase 6 ingest (§5A timestamp normalization).
 */
export async function fetchMt5Candles(
  canonical: CanonicalInstrument,
  tf: Timeframe,
  from: Date,
  to: Date,
  userId?: string,
): Promise<AdapterFetchResult | null> {
  // Resolve a Mt5SymbolSpec row whose mapped symbol is canonical.
  const specs = await db.mt5SymbolSpec.findMany({
    where: { symbol: { contains: canonical.slice(0, 6) } },
    take: 25,
  });
  const candidates = specs.map((s) => s.symbolRaw);
  const exact = candidates.find(
    (s) =>
      s
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "") === canonical,
  );
  const stripped = candidates.find((s) => mapBrokerSymbol(s).canonical === canonical);
  const sourceSymbol = exact ?? stripped;
  if (!sourceSymbol) return null;
  const spec = specs.find((s) => s.symbolRaw === sourceSymbol)!;
  const candles = await db.mt5Candle.findMany({
    where: {
      symbol: sourceSymbol,
      timeframe: tf,
      time: { gte: from, lte: to },
      ...(userId ? { userId } : {}),
    },
    orderBy: { time: "asc" },
    take: 5000,
  });
  return {
    providerId: "mt5",
    sourceSymbol,
    candles: candles.map((c) => ({
      time: c.time,
      open: c.open.toNumber(),
      high: c.high.toNumber(),
      low: c.low.toNumber(),
      close: c.close.toNumber(),
      volume: c.tickVolume ?? undefined,
    })),
    // spec evidence attached for the mapping validator (§6) — exposed via metadata
    ...({
      spec: {
        digits: spec.digits,
        point: spec.point?.toNumber() ?? null,
        contractSize: spec.contractSize?.toNumber() ?? null,
      },
    } as object),
  };
}

/** Quote (bid/ask) from the Phase 6 Mt5Quote table (latest per symbol). */
export async function fetchMt5Quote(
  canonical: CanonicalInstrument,
  userId?: string,
): Promise<{
  providerId: string;
  sourceSymbol: string;
  bid: number;
  ask: number;
  timeMs: number;
  spreadPoints: number | null;
} | null> {
  const specs = await db.mt5SymbolSpec.findMany({
    where: { symbol: { contains: canonical.slice(0, 6) } },
    take: 25,
  });
  const sourceSymbol = specs.find(
    (s) => mapBrokerSymbol(s.symbolRaw).canonical === canonical,
  )?.symbolRaw;
  if (!sourceSymbol) return null;
  const quote = await db.mt5Quote.findFirst({
    where: { symbol: sourceSymbol, ...(userId ? { userId } : {}) },
    orderBy: { updatedAt: "desc" },
  });
  if (!quote || quote.bid == null || quote.ask == null) return null;
  return {
    providerId: "mt5",
    sourceSymbol,
    bid: quote.bid.toNumber(),
    ask: quote.ask.toNumber(),
    timeMs: (quote.tickTime ?? quote.updatedAt).getTime(),
    spreadPoints: quote.spreadPips,
  };
}

/**
 * Live (worker-mode) adapters over the verified Phase 26 classes.
 * Constructed ONLY in the worker (repo rule). The canonical symbol is
 * translated to each provider's wire symbol using THEIR verified maps.
 */
export async function fetchLiveCandles(
  providerId: "deriv" | "twelvedata",
  canonical: CanonicalInstrument,
  tf: Timeframe,
  from: Date,
  to: Date,
): Promise<AdapterFetchResult | null> {
  // Lazy import keeps provider code out of the web bundle entirely.
  const { getMarketProvider } = await import("@/lib/market/provider");
  const provider = getMarketProvider();
  if (provider.name.toLowerCase() !== providerId) return null; // config mismatch → not this provider
  const pair = canonical.slice(0, 3) + "_" + canonical.slice(3); // EURUSD → EUR_USD (Phase 26 convention)
  const candles = await provider.getCandles(pair, tf, from, to);
  return { providerId, sourceSymbol: pair, candles };
}
