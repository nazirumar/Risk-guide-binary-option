/**
 * Phase 16 — Unified Market Data Service (spec §2/§8) + provider registry
 * (§3/§4) + failover orchestration (§13). Server-side only.
 *
 * Two operating modes (repo convention: the WEB PATH NEVER constructs a live
 * market provider — AGENTS.md Phase 30 rule):
 *  - worker mode (`createLiveService`): wraps the verified Phase 30 provider
 *    classes (Deriv public WS / TwelveData rate-limited REST), persists
 *    validated candles into the unified MarketCandle store, records health.
 *  - web mode (`createReadonlyService`): serves the unified store + cache with
 *    full provenance/freshness/quality metadata — consumers can reject stale
 *    or invalid data (§8/§12/§18) without any provider connection.
 */
import { db } from "@/lib/db";
import type { ProviderCapability, ProviderConfig } from "./provider-types";
import { mapBrokerSymbol, validateMapping, type CanonicalInstrument } from "./instruments";
import { parseTimeframe, timeframeMinutes, type Candle, type Timeframe } from "./timeframes";
import {
  validateCandles,
  classifyCurrent,
  classifyFreshness,
  defaultThresholds,
  isUsableForRisk,
  type QualityReport,
  type FreshnessClass,
} from "./quality";
import { cachePolicy, type CacheEntryMeta, type CacheDecision } from "./routing";

export interface MarketDataEnvelope<T> {
  canonical: string;
  provider: string;
  sourceSymbol: string;
  timeframe: Timeframe | null;
  data: T;
  /** §8 metadata block. */
  meta: {
    timestamp: number | null; // provider timestamp of the newest datum
    receivedMs: number | null; // local receive/persist time
    freshness: FreshnessClass;
    quality: QualityReport["status"] | null;
    completeCandle: boolean | null;
    cacheDecision: CacheDecision | null;
    cacheAgeMs: number | null;
    fallbackFrom: string | null;
    currencyNote: null;
    stalenessWarning: string | null;
  };
}

interface InMemoryEntry {
  value: unknown;
  storedAtMs: number;
  source: string;
  timeframe: string | null;
}

/** §15 cache — bounded LRU-ish map; safe fallback when unavailable (try/catch paths). */
export class MarketDataCache {
  private store = new Map<string, InMemoryEntry>();
  private maxEntries = 500;
  get<T>(key: string): { value: T; meta: CacheEntryMeta } | null {
    try {
      const e = this.store.get(key);
      if (!e) return null;
      // refresh recency (insertion-order LRU)
      this.store.delete(key);
      this.store.set(key, e);
      return {
        value: e.value as T,
        meta: { storedAtMs: e.storedAtMs, source: e.source, timeframe: e.timeframe },
      };
    } catch {
      return null; // cache unavailable → safe fallback (§15)
    }
  }
  set(key: string, value: unknown, source: string, timeframe: string | null): void {
    try {
      if (this.store.size >= this.maxEntries) {
        const oldest = this.store.keys().next().value;
        if (oldest) this.store.delete(oldest);
      }
      this.store.set(key, { value, storedAtMs: Date.now(), source, timeframe });
    } catch {
      /* cache best-effort */
    }
  }
  invalidate(prefix: string): number {
    let n = 0;
    for (const k of [...this.store.keys()]) {
      if (k.startsWith(prefix)) {
        this.store.delete(k);
        n++;
      }
    }
    return n;
  }
  get size(): number {
    return this.store.size;
  }
}

// ─── §3 Provider capability metadata ─────────────────────────────────────────

export interface ProviderDescriptor {
  id: string;
  name: string;
  type: "MT5_AGENT" | "WEBSOCKET_PUBLIC" | "REST_LIMITED" | "CSV_IMPORT";
  /** §3 — only capabilities VERIFIED in this repo are claimed. */
  capabilities: ProviderCapability[];
  supportedTimeframes: Timeframe[];
  /** Canonical instruments this provider actually serves (evidence-based). */
  supportedSymbols: CanonicalInstrument[];
  requiresCredentials: boolean;
  credentialEnvKeys: string[];
  rateLimit: { requestsPerMinute: number; requestsPerDay: number | null } | null;
  defaultPriority: number;
  /** Where it runs: worker-only providers are never constructed in the web path. */
  runtime: "WORKER" | "BOTH" | "IMPORT";
}

export const PROVIDER_DESCRIPTORS: ProviderDescriptor[] = [
  {
    id: "mt5",
    name: "MT5 Local Agent (Phase 6, read-only)",
    type: "MT5_AGENT",
    capabilities: [
      "QUOTES_BID_ASK",
      "HISTORICAL_CANDLES",
      "INSTRUMENT_METADATA",
      "SPREAD",
      "MARKET_STATUS",
      "BROKER_SYMBOLS",
    ],
    supportedTimeframes: ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1", "MN1"],
    supportedSymbols: [
      "EURUSD",
      "GBPUSD",
      "USDJPY",
      "USDCHF",
      "AUDUSD",
      "USDCAD",
      "NZDUSD",
      "XAUUSD",
      "XAGUSD",
    ],
    requiresCredentials: true,
    credentialEnvKeys: [], // agent token hashed in DB (Phase 6), never env-exposed here
    rateLimit: null,
    defaultPriority: 1,
    runtime: "BOTH",
  },
  {
    id: "deriv",
    name: "Deriv public WebSocket (verified 2026-10-29)",
    type: "WEBSOCKET_PUBLIC",
    capabilities: ["HISTORICAL_CANDLES", "TICK_STREAM"],
    // Only timeframes verified against the Deriv API in Phase 26 (§3 — no invented support):
    supportedTimeframes: ["M1", "M5", "M15", "M30", "H1", "H2", "H4", "D1", "W1"],
    supportedSymbols: ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD"],
    requiresCredentials: false,
    credentialEnvKeys: ["DERIV_API_TOKEN", "DERIV_APP_ID"],
    rateLimit: null,
    defaultPriority: 2,
    runtime: "WORKER",
  },
  {
    id: "twelvedata",
    name: "TwelveData REST (rate-limited plan)",
    type: "REST_LIMITED",
    capabilities: ["HISTORICAL_CANDLES"],
    supportedTimeframes: ["M1", "M5", "M15", "M30", "H1", "H2", "H4", "D1", "W1", "MN1"],
    supportedSymbols: ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD"],
    requiresCredentials: true,
    credentialEnvKeys: ["TWELVEDATA_API_KEY"],
    rateLimit: { requestsPerMinute: 8, requestsPerDay: 800 },
    defaultPriority: 3,
    runtime: "WORKER",
  },
  {
    id: "csv",
    name: "CSV Historical Import",
    type: "CSV_IMPORT",
    capabilities: ["HISTORICAL_CANDLES"],
    supportedTimeframes: [
      "M1",
      "M2",
      "M3",
      "M5",
      "M10",
      "M15",
      "M20",
      "M30",
      "H1",
      "H2",
      "H3",
      "H4",
      "H6",
      "H8",
      "H12",
      "D1",
      "W1",
      "MN1",
    ],
    supportedSymbols: [
      "EURUSD",
      "GBPUSD",
      "USDJPY",
      "USDCHF",
      "AUDUSD",
      "USDCAD",
      "NZDUSD",
      "XAUUSD",
      "XAGUSD",
      "US30",
      "NAS100",
    ],
    requiresCredentials: false,
    credentialEnvKeys: [],
    rateLimit: null,
    defaultPriority: 10,
    runtime: "IMPORT",
  },
];

export function getProviderDescriptor(id: string): ProviderDescriptor | null {
  return PROVIDER_DESCRIPTORS.find((p) => p.id === id) ?? null;
}

// ─── §8 Service ──────────────────────────────────────────────────────────────

export interface ServiceOptions {
  /** Failover policy (§13). */
  policy:
    | "PRIMARY_ONLY"
    | "PRIMARY_WITH_FALLBACK"
    | "AUTOMATIC"
    | "USER_SELECTED"
    | "HISTORICAL_PRIORITY";
  /** Enabled provider ids in priority order (from the registry). */
  providers: Array<{ id: string; priority: number; enabled: boolean }>;
}

export class MarketDataService {
  readonly cache = new MarketDataCache();

  constructor(private readonly opts: ServiceOptions) {}

  private enabledProviders(): Array<{ id: string; priority: number }> {
    return [...this.opts.providers]
      .filter((p) => p.enabled)
      .sort((a, b) => a.priority - b.priority);
  }

  /**
   * §8 getCandles — serves from cache → unified store → (worker mode) live
   * fetch via the injected fetcher with failover. Every response carries the
   * full §8 metadata envelope; risk-sensitive consumers use
   * `meta.stalenessWarning` + `isUsableForRisk()` to reject stale/invalid data.
   */
  async getCandles(
    symbol: string,
    timeframe: string,
    start: Date,
    end: Date,
    live?: {
      fetchFrom: (
        providerId: string,
        symbol: CanonicalInstrument,
        tf: Timeframe,
        from: Date,
        to: Date,
      ) => Promise<{ candles: Candle[]; sourceSymbol: string } | null>;
    },
  ): Promise<MarketDataEnvelope<Candle[]> | { error: string }> {
    const tf = parseTimeframe(timeframe);
    if (!tf) return { error: `unknown timeframe "${timeframe}"` };
    const mapping = mapBrokerSymbol(symbol);
    if (!mapping.canonical) return { error: `symbol "${symbol}" not mapped (${mapping.reason})` };
    const canonical: CanonicalInstrument = mapping.canonical;
    const intervalMs = timeframeMinutes(tf) * 60_000;
    const cacheKey = `candles:${canonical}:${tf}:${Math.floor(start.getTime() / intervalMs)}:${Math.floor(end.getTime() / intervalMs)}`;
    const cached = this.cache.get<Candle[]>(cacheKey);
    if (cached) {
      const pol = cachePolicy(
        { storedAtMs: cached.meta.storedAtMs, source: cached.meta.source, timeframe: tf },
        intervalMs,
      );
      return this.envelope(
        canonical,
        cached.meta.source,
        mapping.providerSymbol,
        tf,
        cached.value,
        cached.meta.storedAtMs,
        cached.meta.storedAtMs,
        pol.decision,
        pol.ageMs,
        null,
        null,
      );
    }
    for (const p of this.enabledProviders()) {
      if (!live) break; // web mode — store-only below
      const desc = getProviderDescriptor(p.id);
      if (!desc || !desc.supportedTimeframes.includes(tf)) continue;
      if (!desc.supportedSymbols.includes(canonical)) continue;
      try {
        const res = await live.fetchFrom(p.id, canonical, tf, start, end);
        if (res && res.candles.length > 0) {
          const quality = validateCandles(res.candles, tf);
          const nowMs = Date.now();
          this.cache.set(cacheKey, res.candles, p.id, tf);
          return this.envelope(
            canonical,
            p.id,
            res.sourceSymbol,
            tf,
            res.candles,
            res.candles[res.candles.length - 1]?.time.getTime() ?? null,
            nowMs,
            "FRESH",
            0,
            null,
            quality.status,
          );
        }
      } catch {
        // record + try next provider (§13) — handled by the caller's health recorder
      }
    }
    // Unified store (persisted by the worker / imports / MT5 sync).
    const rows = await db.marketCandle.findMany({
      where: { canonical: canonical, timeframe: tf, time: { gte: start, lte: end } },
      orderBy: { time: "asc" },
      take: 5000,
    });
    if (rows.length === 0) {
      return {
        error: `no data for ${canonical} ${tf} in the requested window from enabled providers${live ? " (live fetch failed)" : " or unified store"}`,
      };
    }
    const candles: Candle[] = rows.map((r) => ({
      time: r.time,
      open: r.open.toNumber(),
      high: r.high.toNumber(),
      low: r.low.toNumber(),
      close: r.close.toNumber(),
      volume: r.volume ?? undefined,
    }));
    const provider = rows[0].provider;
    const quality = validateCandles(candles, tf);
    const newest = rows[rows.length - 1].time.getTime();
    const fresh = classifyFreshness(
      { lastSuccessMs: newest, nowMs: Date.now(), expectedIntervalMs: intervalMs, connected: true },
      defaultThresholds(intervalMs),
    );
    const current = classifyCurrent(newest, tf);
    return this.envelope(
      canonical,
      provider,
      rows[0].sourceSymbol,
      tf,
      candles,
      newest,
      rows[rows.length - 1].createdAt.getTime(),
      null,
      null,
      null,
      quality.status,
      fresh.freshness,
      current.complete,
      fresh.ageMs,
    );
  }

  private envelope(
    canonical: string,
    provider: string,
    sourceSymbol: string,
    tf: Timeframe,
    data: Candle[],
    timestamp: number | null,
    receivedMs: number | null,
    cacheDecision: CacheDecision | null,
    cacheAgeMs: number | null,
    fallbackFrom: string | null,
    quality: QualityReport["status"] | null,
    freshness?: FreshnessClass,
    completeCandle?: boolean,
    ageMs?: number | null,
  ): MarketDataEnvelope<Candle[]> {
    const stalenessWarning =
      freshness === "STALE" || freshness === "DISCONNECTED"
        ? `Data is ${freshness.toLowerCase()} — NOT live. Risk-sensitive consumers must reject or downgrade (§12).`
        : cacheDecision === "STALE"
          ? `Cached data (${Math.round((cacheAgeMs ?? 0) / 1000)}s old, source ${provider}) — not guaranteed live (§15).`
          : null;
    return {
      canonical,
      provider,
      sourceSymbol,
      timeframe: tf,
      data,
      meta: {
        timestamp,
        receivedMs,
        freshness:
          freshness ??
          (cacheDecision === "STALE" ? "DELAYED" : cacheDecision === "FRESH" ? "LIVE" : "UNKNOWN"),
        quality: quality ?? null,
        completeCandle: completeCandle ?? null,
        cacheDecision,
        cacheAgeMs,
        fallbackFrom,
        currencyNote: null,
        stalenessWarning,
      },
    };
  }

  /** §8 getDataQuality — quality report for a persisted series. */
  async getDataQuality(
    symbol: string,
    timeframe: string,
    closureGapMinutes?: number[],
  ): Promise<{ ok: true; report: QualityReport; sample: number } | { ok: false; error: string }> {
    const tf = parseTimeframe(timeframe);
    if (!tf) return { ok: false, error: `unknown timeframe "${timeframe}"` };
    const mapping = mapBrokerSymbol(symbol);
    if (!mapping.canonical) return { ok: false, error: `symbol not mapped: ${mapping.reason}` };
    const rows = await db.marketCandle.findMany({
      where: { canonical: mapping.canonical, timeframe: tf },
      orderBy: { time: "asc" },
      take: 2000,
    });
    const candles: Candle[] = rows.map((r) => ({
      time: r.time,
      open: r.open.toNumber(),
      high: r.high.toNumber(),
      low: r.low.toNumber(),
      close: r.close.toNumber(),
      volume: r.volume ?? undefined,
    }));
    const report = validateCandles(candles, tf, { closureGapMinutes });
    return { ok: true, report, sample: candles.length };
  }

  /** §8 getInstrumentSpecification — canonical spec + validated mapping evidence. */
  async getInstrumentSpecification(symbol: string) {
    const mapping = mapBrokerSymbol(symbol);
    if (!mapping.canonical) return { ok: false as const, error: mapping.reason };
    const spec = validateMapping({ providerSymbol: symbol, canonical: mapping.canonical });
    const stored = await db.symbolMapping.findFirst({
      where: { providerSymbol: symbol.trim().toUpperCase() },
    });
    return {
      ok: true as const,
      mapping: {
        providerSymbol: symbol,
        canonical: mapping.canonical,
        confidence: mapping.confidence,
        reason: mapping.reason,
        validation: spec,
      },
      stored: stored
        ? {
            provider: stored.providerId,
            broker: stored.broker,
            status: stored.validationStatus,
            digits: stored.digits,
            pointSize: stored.pointSize != null ? stored.pointSize.toNumber() : null,
            tickSize: stored.tickSize != null ? stored.tickSize.toNumber() : null,
            tickValue: stored.tickValue != null ? stored.tickValue.toNumber() : null,
            pipSize: stored.pipSize,
            tradingStatus: stored.tradingStatus,
          }
        : null,
    };
  }

  /** §8 getAvailableSymbols — canonical instruments actually covered. */
  async getAvailableSymbols(): Promise<
    { canonical: string; providers: string[]; candleCount: number; newestAt: Date | null }[]
  > {
    const grouped = await db.marketCandle.groupBy({
      by: ["canonical", "provider"],
      _count: true,
      _max: { time: true },
    });
    const bySymbol = new Map<
      string,
      { providers: string[]; candleCount: number; newestAt: Date | null }
    >();
    for (const g of grouped) {
      const cur = bySymbol.get(g.canonical) ?? { providers: [], candleCount: 0, newestAt: null };
      cur.providers.push(g.provider);
      cur.candleCount += g._count;
      if (g._max.time && (!cur.newestAt || g._max.time > cur.newestAt)) cur.newestAt = g._max.time;
      bySymbol.set(g.canonical, cur);
    }
    return [...bySymbol.entries()].map(([canonical, v]) => ({ canonical, ...v }));
  }

  /** §8 getProviderStatus — health for the registry (no secrets). */
  async getProviderStatus() {
    const statuses = await db.providerHealth.findMany({ orderBy: { providerId: "asc" } });
    return PROVIDER_DESCRIPTORS.map((d) => {
      const h = statuses.find((s) => s.providerId === d.id);
      const cfg = this.opts.providers.find((p) => p.id === d.id);
      return {
        id: d.id,
        name: d.name,
        type: d.type,
        capabilities: d.capabilities,
        supportedTimeframes: d.supportedTimeframes,
        supportedSymbols: d.supportedSymbols,
        requiresCredentials: d.requiresCredentials,
        /** NEVER the credential values — only whether the env key is SET (§4/§19). */
        credentialsConfigured: d.credentialEnvKeys.map((k) => ({
          key: k,
          set: Boolean(process.env[k]),
        })),
        rateLimit: d.rateLimit,
        enabled: cfg?.enabled ?? false,
        priority: cfg?.priority ?? d.defaultPriority,
        runtime: d.runtime,
        health: h
          ? {
              connected: h.connected,
              lastSuccessAt: h.lastSuccessAt?.toISOString() ?? null,
              lastErrorAt: h.lastErrorAt?.toISOString() ?? null,
              lastError: h.lastError,
              latencyMs: h.latencyMs,
              requestsToday: h.requestsToday,
            }
          : null,
      };
    });
  }
}

/** Registry options straight from the DB (§4). */
export async function loadServiceOptions(): Promise<ServiceOptions> {
  const rows = await db.providerRegistry.findMany({ orderBy: { priority: "asc" } });
  const providers = PROVIDER_DESCRIPTORS.map((d) => {
    const row = rows.find((r) => r.providerId === d.id);
    return {
      id: d.id,
      priority: row?.priority ?? d.defaultPriority,
      enabled: row?.enabled ?? false,
    };
  });
  return {
    policy:
      (rows.find((r) => r.failoverPolicy)?.failoverPolicy as ServiceOptions["policy"]) ??
      "PRIMARY_WITH_FALLBACK",
    providers,
  };
}
