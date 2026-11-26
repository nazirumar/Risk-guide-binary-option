/**
 * Phase 16 — provider-types: capability + config vocabulary shared by the
 * service, adapters and the registry (§3/§4).
 */

export type ProviderCapability =
  | "QUOTES_BID_ASK" // current quote with bid/ask — verified per provider only
  | "LAST_PRICE" // last trade price (indices/CFDs)
  | "TICK_STREAM" // live tick stream
  | "HISTORICAL_CANDLES" // historical OHLCV
  | "HISTORICAL_TICKS" // raw tick history (rare)
  | "INSTRUMENT_METADATA" // specs: digits/point/tick value/contract size
  | "SPREAD" // explicit spread data
  | "VOLUME" // volume (tick or real — documented)
  | "MARKET_STATUS" // open/closed/session state
  | "TIME_SYNC" // provider/server time synchronization
  | "BROKER_SYMBOLS"; // broker-specific symbol list

export interface ProviderConfig {
  id: string;
  enabled: boolean;
  priority: number;
  /** Symbols explicitly configured for this provider (canonical ids). */
  symbols: string[];
  /** Timeframes explicitly enabled. */
  timeframes: string[];
  /** Polling frequency for provider-compliant polling (§9) — ms. */
  pollingMs: number | null;
  /** Failover policy override (null = service default). */
  failoverPolicy: string | null;
  /**
   * Credential reference — NEVER the secret itself: env var NAMES only
   * (§4/§19). The service reads `process.env[key]` server-side and the UI is
   * told only whether each key is set.
   */
  credentialEnvKeys: string[];
}

export interface ProviderHealthSnapshot {
  providerId: string;
  connected: boolean;
  lastSuccessAt: Date | null;
  lastErrorAt: Date | null;
  lastError: string | null;
  latencyMs: number | null;
  requestsToday: number;
}

export type ProviderId = "mt5" | "deriv" | "twelvedata" | "csv";
