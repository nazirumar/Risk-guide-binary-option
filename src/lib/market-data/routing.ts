/**
 * Phase 16 — Provider divergence detection (§14), failover policy (§13) and
 * cache policies (§15). Pure + deterministic.
 */
import { INSTRUMENT_SPECS, type CanonicalInstrument } from "./instruments";

// ─── §14 Divergence ──────────────────────────────────────────────────────────

export interface QuoteSample {
  provider: string;
  bid: number | null;
  ask: number | null;
  /** Provider timestamp of the quote. */
  timeMs: number;
}

export interface DivergenceTolerance {
  /** Max allowed bid/ask divergence in pips between providers (configurable, §14). */
  maxBidAskPips: number;
  /** Max mid-price divergence in pips. */
  maxMidPips: number;
  /** Max timestamp difference between samples (ms). */
  maxTimestampSkewMs: number;
}

/** Volatility/instrument-aware default tolerance (configurable per instrument). */
export function defaultDivergenceTolerance(symbol: CanonicalInstrument): DivergenceTolerance {
  const spread = INSTRUMENT_SPECS[symbol]?.typicalSpreadPips ?? 2;
  return {
    maxBidAskPips: Math.max(2, spread * 3),
    maxMidPips: Math.max(2, spread * 2.5),
    maxTimestampSkewMs: 10_000,
  };
}

export function pips(diff: number, symbol: CanonicalInstrument): number {
  const pipSize = INSTRUMENT_SPECS[symbol]?.pipSize ?? 0.0001;
  return Math.abs(diff) / pipSize;
}

export interface DivergenceResult {
  comparable: boolean;
  bidDivergencePips: number | null;
  askDivergencePips: number | null;
  midDivergencePips: number | null;
  spreadDivergencePips: number | null;
  timestampSkewMs: number | null;
  flagged: boolean;
  reasons: string[];
  note: string;
}

/**
 * Compare two synchronized quote samples (§14). Providers legitimately differ
 * (liquidity, spreads, timing) — divergence within tolerance is NORMAL, only
 * exceeding configurable tolerance is flagged with evidence (§14).
 */
export function compareQuotes(
  a: QuoteSample,
  b: QuoteSample,
  symbol: CanonicalInstrument,
  tolerance?: DivergenceTolerance,
): DivergenceResult {
  const t = tolerance ?? defaultDivergenceTolerance(symbol);
  const reasons: string[] = [];
  const note =
    "Providers legitimately differ (liquidity, broker spreads, quote timing). Divergence within tolerance is normal — only excessive divergence is flagged (§14).";
  const skew = Math.abs(a.timeMs - b.timeMs);
  const bid = a.bid != null && b.bid != null ? pips(a.bid - b.bid, symbol) : null;
  const ask = a.ask != null && b.ask != null ? pips(a.ask - b.ask, symbol) : null;
  const midA = a.bid != null && a.ask != null ? (a.bid + a.ask) / 2 : null;
  const midB = b.bid != null && b.ask != null ? (b.bid + b.ask) / 2 : null;
  const mid = midA != null && midB != null ? pips(midA - midB, symbol) : null;
  const spreadA = a.bid != null && a.ask != null ? a.ask - a.bid : null;
  const spreadB = b.bid != null && b.ask != null ? b.ask - b.bid : null;
  const spread = spreadA != null && spreadB != null ? pips(spreadA - spreadB, symbol) : null;
  if (skew > t.maxTimestampSkewMs)
    reasons.push(
      `timestamp skew ${skew}ms > ${t.maxTimestampSkewMs}ms — samples not synchronized; re-compare with fresher quotes`,
    );
  if (bid != null && bid > t.maxBidAskPips)
    reasons.push(`bid divergence ${bid.toFixed(1)} pips > tolerance ${t.maxBidAskPips}`);
  if (ask != null && ask > t.maxBidAskPips)
    reasons.push(`ask divergence ${ask.toFixed(1)} pips > tolerance ${t.maxBidAskPips}`);
  if (mid != null && mid > t.maxMidPips)
    reasons.push(`mid divergence ${mid.toFixed(1)} pips > tolerance ${t.maxMidPips}`);
  return {
    comparable: a.bid != null && b.bid != null,
    bidDivergencePips: bid,
    askDivergencePips: ask,
    midDivergencePips: mid,
    spreadDivergencePips: spread,
    timestampSkewMs: skew,
    flagged: reasons.length > 0,
    reasons,
    note,
  };
}

// ─── §13 Failover policy ─────────────────────────────────────────────────────

export type FailoverPolicy =
  "PRIMARY_ONLY" | "PRIMARY_WITH_FALLBACK" | "AUTOMATIC" | "USER_SELECTED" | "HISTORICAL_PRIORITY";

export interface FailoverCandidate {
  providerId: string;
  priority: number;
  connected: boolean;
  /** Does the candidate support this canonical symbol + timeframe? */
  supportsSymbol: boolean;
  supportsTimeframe: boolean;
  freshness: "LIVE" | "FRESH" | "DELAYED" | "STALE" | "DISCONNECTED" | "UNKNOWN";
}

export interface FailoverDecision {
  action: "USE_PRIMARY" | "FAILOVER" | "REJECT" | "WAIT";
  chosenProvider: string | null;
  reasons: string[];
  /** Evidence recorded for audit (§13.8). */
  evidence: string;
}

/**
 * Deterministic failover decision (§13). Switching requires ALL of:
 * primary actually failed/unusable → candidate connected + supports the
 * symbol AND timeframe + data not stale. Divergence checks happen at the
 * service layer after comparison — never blind switching (§13).
 */
export function decideFailover(
  primary: FailoverCandidate,
  candidates: FailoverCandidate[],
  policy: FailoverPolicy,
  primaryQualityOk: boolean,
): FailoverDecision {
  const reasons: string[] = [];
  if (policy === "PRIMARY_ONLY" || policy === "USER_SELECTED") {
    return {
      action: primaryQualityOk ? "USE_PRIMARY" : "REJECT",
      chosenProvider: policy === "USER_SELECTED" ? primary.providerId : primary.providerId,
      reasons: [`policy ${policy} — no automatic switching`],
      evidence: `policy=${policy} primaryOk=${primaryQualityOk}`,
    };
  }
  if (
    primaryQualityOk &&
    primary.connected &&
    (primary.freshness === "LIVE" || primary.freshness === "FRESH")
  ) {
    return {
      action: "USE_PRIMARY",
      chosenProvider: primary.providerId,
      reasons: ["primary healthy"],
      evidence: "primary healthy",
    };
  }
  reasons.push(
    `primary unusable (connected=${primary.connected}, freshness=${primary.freshness}, qualityOk=${primaryQualityOk})`,
  );
  if (policy === ("WAIT" as FailoverPolicy)) {
    return { action: "WAIT", chosenProvider: null, reasons, evidence: reasons.join("; ") };
  }
  const usable = candidates
    .filter((c) => c.providerId !== primary.providerId)
    .filter(
      (c) =>
        c.connected &&
        c.supportsSymbol &&
        c.supportsTimeframe &&
        (c.freshness === "LIVE" || c.freshness === "FRESH" || c.freshness === "DELAYED"),
    )
    .sort((a, b) => a.priority - b.priority);
  if (usable.length === 0) {
    return {
      action: primaryQualityOk ? "USE_PRIMARY" : "REJECT",
      chosenProvider: null,
      reasons: [
        ...reasons,
        "no secondary meets capability/freshness requirements — refuse unsafe switch (§13.7)",
      ],
      evidence: reasons.join("; "),
    };
  }
  const chosen = usable[0];
  return {
    action: "FAILOVER",
    chosenProvider: chosen.providerId,
    reasons: [
      ...reasons,
      `secondary ${chosen.providerId} connected, supports symbol+timeframe, freshness=${chosen.freshness}`,
    ],
    evidence: `${reasons.join("; ")} → failover to ${chosen.providerId}`,
  };
}

// ─── §15 Cache policies ──────────────────────────────────────────────────────

export interface CacheEntryMeta {
  storedAtMs: number;
  source: string;
  timeframe: string | null;
}

export type CacheDecision = "FRESH" | "STALE" | "EXPIRED";

/**
 * Timeframe-aware cache TTL (§15): quotes 15s; candles ≤ 1× interval
 * (bounded 2s..15min). A served stale entry is always labeled with its age +
 * source so it can never masquerade as live (§15).
 */
export function cachePolicy(
  meta: CacheEntryMeta,
  expectedIntervalMs: number,
  nowMs: number = Date.now(),
): { decision: CacheDecision; ageMs: number; ttlMs: number } {
  const ttl =
    meta.timeframe == null ? 15_000 : Math.max(2_000, Math.min(expectedIntervalMs, 15 * 60_000));
  const age = nowMs - meta.storedAtMs;
  const decision: CacheDecision = age <= ttl ? "FRESH" : age <= ttl * 4 ? "STALE" : "EXPIRED";
  return { decision, ageMs: age, ttlMs: ttl };
}
