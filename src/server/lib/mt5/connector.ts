/**
 * Phase 6 — MT5 connector abstraction (§4).
 *
 * The server NEVER talks to an MT5 terminal directly (it cannot — this is a
 * Linux cloud deployment; the terminal requires Windows). Instead:
 *
 *   Mt5Connector (interface) ── AgentIngestConnector   (data pushed by the
 *     local Windows agent over an authenticated HTTPS API — the production
 *     implementation)
 *                            ── MockMt5Connector        (CI / unit tests)
 *
 * Both expose the SAME read surface. The agent-side collector enforces the
 * read-only allowlist locally too (defense in depth; see readonly-guard).
 */
import { assertReadOnlyOperation, type Mt5ReadCapability } from "./readonly-guard";

/** Error taxonomy (§17) — actionable messages, no stack leakage. */
export type Mt5ErrorCode =
  | "TERMINAL_NOT_INSTALLED"
  | "TERMINAL_NOT_RUNNING"
  | "TERMINAL_NOT_AUTHORIZED"
  | "WRONG_ACCOUNT"
  | "WRONG_SERVER"
  | "CONNECTION_TIMEOUT"
  | "BRIDGE_DISCONNECTED"
  | "PERMISSION_ERROR"
  | "SYMBOL_NOT_FOUND"
  | "INVALID_MARKET_DATA"
  | "BROKER_UNAVAILABLE"
  | "HISTORY_UNAVAILABLE"
  | "RATE_LIMITED"
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED";

export class Mt5ConnectorError extends Error {
  constructor(
    public readonly code: Mt5ErrorCode,
    message: string,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "Mt5ConnectorError";
  }
}

export interface Mt5AccountSnapshot {
  login: string;
  brokerName: string | null;
  server: string | null;
  currency: string;
  balance: string;
  equity: string;
  margin: string;
  freeMargin: string;
  marginLevel: string | null;
  leverage: number | null;
  tradeMode: string | null;
}

export interface Mt5PositionSnapshot {
  ticket: string;
  positionId: string | null;
  symbolRaw: string;
  type: string; // raw POSITION_TYPE_*
  volumeLots: string;
  entryPrice: string;
  currentPrice: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  openTimeSec: number;
  profit: string;
  swap: string;
  commission: string | null;
  magic: string | null;
  comment: string | null;
}

export interface Mt5OrderSnapshot {
  ticket: string;
  symbolRaw: string;
  orderType: string;
  volumeLots: string;
  priceOpen: string | null;
  priceCurrent: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  timeSetupSec: number | null;
  magic: string | null;
  comment: string | null;
  state: string | null;
}

export interface Mt5DealSnapshot {
  dealTicket: string;
  orderId: string | null;
  positionId: string | null;
  symbolRaw: string | null;
  type: string; // raw DEAL_TYPE_*
  entry: string | null; // raw DEAL_ENTRY_*
  volumeLots: string;
  price: string | null;
  profit: string;
  commission: string;
  swap: string;
  fee: string;
  executedAtSec: number;
  brokerTimeRawSec: number | null;
  comment: string | null;
}

export interface Mt5SymbolSpecSnapshot {
  symbolRaw: string;
  description: string | null;
  base: string | null;
  quote: string | null;
  contractSize: string | null;
  digits: number | null;
  point: string | null;
  tickSize: string | null;
  tickValue: string | null;
  volumeMin: string | null;
  volumeMax: string | null;
  volumeStep: string | null;
  tradeMode: string | null;
  marginInitial: string | null;
}

export interface Mt5QuoteSnapshot {
  symbolRaw: string;
  bid: string | null;
  ask: string | null;
  last: string | null;
  spreadPips: number | null;
  tickTimeSec: number | null;
}

export interface Mt5CandleSnapshot {
  symbolRaw: string;
  timeframe: string;
  timeSec: number;
  open: string;
  high: string;
  low: string;
  close: string;
  tickVolume: number | null;
  spread: number | null;
}

export interface Mt5TerminalInfo {
  name: string | null;
  build: number | null;
  company: string | null;
  path: string | null;
  connected: boolean;
  tradeAllowed: boolean;
}

export interface Mt5PullResult {
  terminal: Mt5TerminalInfo | null;
  account: Mt5AccountSnapshot | null;
  positions: Mt5PositionSnapshot[];
  orders: Mt5OrderSnapshot[];
  deals: Mt5DealSnapshot[];
  symbolSpecs: Mt5SymbolSpecSnapshot[];
  quotes: Mt5QuoteSnapshot[];
  candles: Mt5CandleSnapshot[];
  /** Deals fetched were those opened at/after this watermark (incremental). */
  historyFromSec: number | null;
}

export interface Mt5Connector {
  readonly kind: "AGENT_INGEST" | "MOCK";
  /** Capability check — every method calls assertReadOnlyOperation first. */
  detectTerminal(): Promise<Mt5TerminalInfo>;
  pullAccount(): Promise<Mt5AccountSnapshot>;
  pullPositions(): Promise<Mt5PositionSnapshot[]>;
  pullOrders(): Promise<Mt5OrderSnapshot[]>;
  pullSymbols(): Promise<Mt5SymbolSpecSnapshot[]>;
  pullDeals(fromSec: number | null): Promise<{ deals: Mt5DealSnapshot[]; fromSec: number | null }>;
  pullQuotes(): Promise<Mt5QuoteSnapshot[]>;
  pullCandles(symbol: string, timeframe: string, count: number): Promise<Mt5CandleSnapshot[]>;
  disconnect(): Promise<void>;
}

/** Shared guard so every implementation fails closed on write capabilities. */
export function guardCapability(capability: Mt5ReadCapability): void {
  assertReadOnlyOperation(capability);
}
