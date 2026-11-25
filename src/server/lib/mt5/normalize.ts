/**
 * Phase 6 — MT5 → RiskGuard normalization layer (§12).
 *
 * Pure + deterministic: raw MT5 payloads in, domain types out. Timestamps
 * normalize to UTC (seconds or milliseconds epoch); the broker wall-clock
 * value is preserved separately for audit. Volumes/prices are decimal-safe
 * strings after range validation. Symbol names normalize through the
 * connection's mapping rules (§10 — never assume "EURUSD" literally).
 */
import Decimal from "decimal.js";

export interface SymbolMapRule {
  kind: "SUFFIX" | "PREFIX" | "EXACT";
  value: string;
  replacement: string;
}

/** Parse connection-level rules: "suffix:.a", "prefix:m", "exact:EURUSD=EURUSDc". */
export function parseSymbolMapRules(rules: readonly string[]): SymbolMapRule[] {
  const out: SymbolMapRule[] = [];
  for (const raw of rules) {
    const r = raw.trim();
    if (!r) continue;
    if (r.toLowerCase().startsWith("suffix:"))
      out.push({ kind: "SUFFIX", value: r.slice(7), replacement: "" });
    else if (r.toLowerCase().startsWith("prefix:"))
      out.push({ kind: "PREFIX", value: r.slice(7), replacement: "" });
    else if (r.toLowerCase().startsWith("exact:")) {
      const [value, replacement] = r.slice(6).split("=", 2);
      if (value) out.push({ kind: "EXACT", value, replacement: replacement ?? "" });
    }
  }
  return out;
}

/**
 * Normalize a broker symbol to the canonical RiskGuard symbol.
 * Rules apply in order; fallback strips common broker decorations
 * (".", "-" suffixes/prefixes with alphanumerics) before giving up and
 * returning the raw name uppercased — mapping is support, never a guess
 * that silently renames a symbol.
 */
export function normalizeSymbol(raw: string, rules: readonly SymbolMapRule[] = []): string {
  let s = (raw ?? "").trim();
  if (!s) return "";
  for (const rule of rules) {
    if (rule.kind === "EXACT" && s === rule.value) return rule.replacement.toUpperCase();
    if (rule.kind === "SUFFIX" && s.endsWith(rule.value)) s = s.slice(0, -rule.value.length);
    if (rule.kind === "PREFIX" && s.startsWith(rule.value)) s = s.slice(rule.value.length);
  }
  const upper = s.toUpperCase();
  // Conservative decoration strip: only "." or "-" separated broker tags.
  const decorMatch = upper.match(/^([A-Z0-9]{2,12})(?:[.\-][A-Z0-9]{1,8})+$/);
  if (decorMatch) return decorMatch[1];
  return upper;
}

/** MT5 epoch seconds (or ms) → UTC Date; null when invalid. */
export function mt5TimestampToUtc(secondsOrMs: number | null | undefined): Date | null {
  if (secondsOrMs == null || !Number.isFinite(secondsOrMs) || secondsOrMs <= 0) return null;
  // MT5 returns server-epoch seconds; values < 10^12 are seconds, ≥ are ms.
  const ms = secondsOrMs < 1e12 ? secondsOrMs * 1000 : secondsOrMs;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type NormalizedDirection = "LONG" | "SHORT";

export function normalizeDirection(mt5PositionType: string | number): NormalizedDirection | null {
  // MT5: POSITION_TYPE_BUY = 0, POSITION_TYPE_SELL = 1
  if (
    mt5PositionType === 0 ||
    mt5PositionType === "0" ||
    /^POSITION_TYPE_BUY$/i.test(String(mt5PositionType)) ||
    String(mt5PositionType).toUpperCase() === "BUY"
  )
    return "LONG";
  if (
    mt5PositionType === 1 ||
    mt5PositionType === "1" ||
    /^POSITION_TYPE_SELL$/i.test(String(mt5PositionType)) ||
    String(mt5PositionType).toUpperCase() === "SELL"
  )
    return "SHORT";
  return null;
}

export type NormalizedDealType =
  | "BUY"
  | "SELL"
  | "BALANCE"
  | "CREDIT"
  | "CHARGE"
  | "CORRECTION"
  | "BONUS"
  | "COMMISSION"
  | "COMMISSION_AGENT"
  | "INTEREST"
  | "BUY_CANCELED"
  | "SELL_CANCELED"
  | "DIVIDEND"
  | "DIVIDEND_FRANKED"
  | "TAX"
  | "AGENT"
  | "SO_COMPENSATION"
  | "UNKNOWN";

const DEAL_TYPE_BY_CODE: Record<number, NormalizedDealType> = {
  0: "BUY",
  1: "SELL",
  2: "BALANCE",
  3: "CREDIT",
  4: "CHARGE",
  5: "CORRECTION",
  6: "BONUS",
  7: "COMMISSION",
  8: "COMMISSION_AGENT",
  9: "INTEREST",
  10: "BUY_CANCELED",
  11: "SELL_CANCELED",
  12: "DIVIDEND",
  13: "DIVIDEND_FRANKED",
  14: "TAX",
  15: "AGENT",
  16: "SO_COMPENSATION",
};

export function normalizeDealType(mt5DealType: string | number): NormalizedDealType {
  if (typeof mt5DealType === "number" && DEAL_TYPE_BY_CODE[mt5DealType])
    return DEAL_TYPE_BY_CODE[mt5DealType];
  const n = Number(mt5DealType);
  if (Number.isFinite(n) && DEAL_TYPE_BY_CODE[n]) return DEAL_TYPE_BY_CODE[n];
  const s = String(mt5DealType)
    .toUpperCase()
    .replace(/^DEAL_TYPE_/, "");
  if (DEAL_TYPE_BY_CODE[Number(s)]) return DEAL_TYPE_BY_CODE[Number(s)];
  const known = [
    "BUY",
    "SELL",
    "BALANCE",
    "CREDIT",
    "CHARGE",
    "CORRECTION",
    "BONUS",
    "COMMISSION",
    "COMMISSION_AGENT",
    "INTEREST",
    "BUY_CANCELED",
    "SELL_CANCELED",
    "DIVIDEND",
    "DIVIDEND_FRANKED",
    "TAX",
    "AGENT",
    "SO_COMPENSATION",
  ];
  return known.includes(s) ? (s as NormalizedDealType) : "UNKNOWN";
}

export type NormalizedEntryType = "IN" | "OUT" | "INOUT" | "OUT_BY";

export function normalizeEntryType(
  mt5EntryType: string | number | null | undefined,
): NormalizedEntryType | null {
  if (mt5EntryType == null || mt5EntryType === "") return null;
  // DEAL_ENTRY_IN = 0, OUT = 1, INOUT = 2, OUT_BY = 3
  const byCode: Record<number, NormalizedEntryType> = {
    0: "IN",
    1: "OUT",
    2: "INOUT",
    3: "OUT_BY",
  };
  const n = Number(mt5EntryType);
  if (Number.isFinite(n) && byCode[n]) return byCode[n];
  const s = String(mt5EntryType)
    .toUpperCase()
    .replace(/^DEAL_ENTRY_/, "");
  return (["IN", "OUT", "INOUT", "OUT_BY"] as const).includes(s as never)
    ? (s as NormalizedEntryType)
    : null;
}

/** Decimal-safe numeric field with range validation. */
export function normalizeDecimal(
  value: number | string | null | undefined,
  opts: { min?: number; max?: number; required?: boolean; decimals?: number } = {},
): { ok: true; value: string } | { ok: false; message: string } {
  if (value == null || value === "") {
    return opts.required
      ? { ok: false, message: "Required numeric value is missing." }
      : { ok: true, value: "0" };
  }
  let d: Decimal;
  try {
    d = new Decimal(String(value));
  } catch {
    return { ok: false, message: `Not a valid number: ${String(value)}` };
  }
  if (!d.isFinite()) return { ok: false, message: `Not a finite number: ${String(value)}` };
  if (opts.min != null && d.lessThan(opts.min))
    return { ok: false, message: `Value ${d.toString()} below minimum ${opts.min}.` };
  if (opts.max != null && d.greaterThan(opts.max))
    return { ok: false, message: `Value ${d.toString()} above maximum ${opts.max}.` };
  return {
    ok: true,
    value: (opts.decimals != null ? d.toDecimalPlaces(opts.decimals) : d).toString(),
  };
}

/**
 * Decimal-safe coercion that never throws/branches: invalid input collapses
 * to `fallback` (default "0") — for broker numeric fields where a bad value
 * must not abort the whole sync (the syncWarnings surface it instead).
 */
export function numOr(
  value: number | string | null | undefined,
  opts: { min?: number; max?: number; decimals?: number; nullish?: boolean } = {},
  fallback: string | null = "0",
): string | null {
  if (value == null || value === "") return fallback;
  const r = normalizeDecimal(value, opts);
  return r.ok ? r.value : fallback;
}

/** Currency code: 3-letter uppercase (NGN, USD, ZAR… all allowed). */
export function normalizeCurrency(code: string | null | undefined): string {
  const s = (code ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : "";
}

/** Account identifier protection: mask all but the last 3 digits (§6). */
export function maskAccountIdentifier(login: string | null | undefined): string {
  const s = (login ?? "").trim();
  if (!s) return "—";
  if (s.length <= 3) return `***${s}`;
  return `${"*".repeat(Math.min(6, s.length - 3))}${s.slice(-3)}`;
}

/** Structured-log redaction: never emit tokens or logins. */
export function redactForLog(payload: Record<string, unknown>): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...payload };
  for (const key of Object.keys(clone)) {
    const k = key.toLowerCase();
    if (
      k.includes("token") ||
      k.includes("authorization") ||
      k.includes("password") ||
      k.includes("secret")
    ) {
      clone[key] = "[REDACTED]";
    } else if (k === "login" || k === "mt5login") {
      clone[key] = maskAccountIdentifier(String(clone[key] ?? ""));
    }
  }
  return clone;
}

/** OHLC bar validation: positive prices, high ≥ max(open, close), low ≤ min. */
export function validateCandle(c: {
  open: number | string;
  high: number | string;
  low: number | string;
  close: number | string;
}): { ok: true } | { ok: false; message: string } {
  const o = new Decimal(String(c.open));
  const h = new Decimal(String(c.high));
  const l = new Decimal(String(c.low));
  const cl = new Decimal(String(c.close));
  if ([o, h, l, cl].some((x) => !x.isFinite() || x.lessThanOrEqualTo(0))) {
    return { ok: false, message: "Candle prices must be positive finite numbers." };
  }
  if (h.lessThan(Decimal.max(o, cl)) || l.greaterThan(Decimal.min(o, cl))) {
    return {
      ok: false,
      message: `Invalid candle geometry: high/low do not enclose open/close (${o.toString()}/${h.toString()}/${l.toString()}/${cl.toString()}).`,
    };
  }
  return { ok: true };
}

export const MT5_TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"] as const;
export type Mt5Timeframe = (typeof MT5_TIMEFRAMES)[number];

export function normalizeTimeframe(tf: string | number): Mt5Timeframe | null {
  const s = String(tf)
    .toUpperCase()
    .replace(/^(PERIOD_|MT5_)/, "");
  return (MT5_TIMEFRAMES as readonly string[]).includes(s) ? (s as Mt5Timeframe) : null;
}
