/**
 * Phase 17 — pure normalization/validation helpers for scanner inputs.
 *
 * Browser-safe (Intl only, no Node APIs). All ordering is code-unit based so
 * the result is identical in every process, locale and timezone.
 */
import { parseTimeframe, TIMEFRAMES, type Timeframe } from "@/lib/market-data/timeframes";
import {
  SCANNER_CONFIG_LIMITS,
  SCANNER_SESSION_FILTERS,
  SCANNER_STRATEGY_PROFILES,
} from "./defaults";
import { SCANNER_EVIDENCE_CATEGORIES } from "./types";

const SYMBOL_PATTERN = /^[A-Z0-9]{3,12}$/;

/**
 * EUR/USD, eur-usd and EURUSD all become EURUSD. Only common pair separators
 * are removed; any other character is preserved so validation can REJECT it
 * rather than silently accepting a malformed instrument.
 */
export function normalizeSymbol(input: string): string {
  if (typeof input !== "string") return "";
  return input
    .trim()
    .toUpperCase()
    .replace(/[/\-._:]/g, "");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Valid timeframes only, unique, sorted shortest-first and capped by config. */
export function normalizeTimeframes(input: readonly string[]): string[] {
  if (!Array.isArray(input)) return [];
  const unique = new Set<string>();
  for (const value of input) {
    const tf = parseTimeframe(typeof value === "string" ? value : "");
    if (tf) unique.add(tf);
  }
  return [...unique]
    .sort((a, b) => {
      const diff = TIMEFRAMES[a].minutes - TIMEFRAMES[b].minutes;
      return diff !== 0 ? diff : compareText(a, b);
    })
    .slice(0, SCANNER_CONFIG_LIMITS.maxTimeframesPerScan);
}

/** Valid strategy profiles only, unique, canonical order, capped by config. */
export function normalizeProfiles(input: readonly string[]): string[] {
  if (!Array.isArray(input)) return [];
  const order = new Map<string, number>(
    SCANNER_STRATEGY_PROFILES.map((profile, index) => [profile, index]),
  );
  const unique = new Set<string>();
  for (const value of input) {
    const profile = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (order.has(profile)) unique.add(profile);
  }
  return [...unique]
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0) || compareText(a, b))
    .slice(0, SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument);
}

const USD_MAJORS = new Set(["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD"]);
const METAL_PREFIXES = ["XAU", "XAG", "XPT", "XPD", "GOLD", "SILVER"] as const;
const INDEX_SYMBOLS = new Set([
  "US30",
  "US500",
  "SPX500",
  "SP500",
  "SPX",
  "NAS100",
  "NDX100",
  "NDX",
  "DJI",
  "UK100",
  "FTSE100",
  "GER40",
  "DAX",
  "CAC40",
  "JPN225",
  "NIKKEI",
  "AUS200",
]);

/** Risk-exposure grouping. Deterministic and independent of provider naming. */
export function concentrationGroup(symbol: string): string {
  const s = normalizeSymbol(symbol);
  if (!s) return "OTHER";
  if (USD_MAJORS.has(s)) return "USD_MAJORS";
  if (METAL_PREFIXES.some((prefix) => s.startsWith(prefix))) return "METALS";
  if (INDEX_SYMBOLS.has(s) || s.endsWith("INDEX") || s.endsWith("IDX")) return "INDICES";
  // Six-letter non-major FX pairs are crosses; minor USD pairs (USDTRY, etc.)
  // and crypto/other products stay OTHER rather than being mislabelled.
  if (/^[A-Z]{6}$/.test(s) && !s.includes("USD")) return "CROSSES";
  return "OTHER";
}

function hourAndWeekday(now: Date, timezone: string): { hour: number; weekday: string } {
  let zone = timezone && timezone.trim() ? timezone.trim() : "UTC";
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    }).formatToParts(now);
  } catch {
    // Invalid IANA zone must never throw from a request path.
    zone = "UTC";
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    }).formatToParts(now);
  }
  const hourText = parts.find((p) => p.type === "hour")?.value ?? "0";
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  return { hour: Number.parseInt(hourText, 10) % 24, weekday };
}

/**
 * Local-hour windows in the supplied IANA timezone:
 *   Asia 21:00–07:59, London 08:00–12:59, overlap 13:00–15:59,
 *   New York 16:00–20:59. Saturday/Sunday (local) => OFF_HOURS.
 * The windows are deliberately hour-based and timezone-local: deterministic,
 * explainable and independent of any live market-hours provider.
 */
export function sessionAt(now: Date, timezone: string = "UTC"): string {
  const { hour, weekday } = hourAndWeekday(now, timezone);
  if (weekday === "Sat" || weekday === "Sun") return "OFF_HOURS";
  if (hour >= 13 && hour < 16) return "LONDON_NEW_YORK_OVERLAP";
  if (hour >= 8 && hour < 13) return "LONDON";
  if (hour >= 16 && hour < 21) return "NEW_YORK";
  return "ASIA";
}

/** ANY/ALL/CUSTOM mean "no explicit restriction"; otherwise exact session match. */
export function sessionAllowed(session: string, filters: readonly string[]): boolean {
  if (!Array.isArray(filters) || filters.length === 0) return true;
  const normalized = filters
    .filter((f): f is string => typeof f === "string")
    .map((f) => f.trim().toUpperCase());
  if (normalized.some((f) => f === "ANY" || f === "ALL" || f === "CUSTOM")) return true;
  return normalized.includes(session.trim().toUpperCase());
}

/** Uppercase, unique, syntactically valid symbols within the configured cap. */
export function validateWatchlistInstruments(input: readonly string[]): {
  ok: boolean;
  symbols: string[];
  error?: string;
} {
  if (!Array.isArray(input)) {
    return { ok: false, symbols: [], error: "Instruments must be an array." };
  }
  if (input.length === 0) {
    return { ok: false, symbols: [], error: "At least one instrument is required." };
  }
  if (input.length > SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist) {
    return {
      ok: false,
      symbols: [],
      error: `A watchlist may contain at most ${SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist} instruments.`,
    };
  }
  const symbols: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < input.length; index++) {
    const symbol = normalizeSymbol(input[index] ?? "");
    if (!SYMBOL_PATTERN.test(symbol)) {
      return {
        ok: false,
        symbols: [],
        error: `Invalid instrument symbol at position ${index + 1}; use 3-12 letters or digits.`,
      };
    }
    if (seen.has(symbol)) {
      return { ok: false, symbols: [], error: `Duplicate instrument: ${symbol}.` };
    }
    seen.add(symbol);
    symbols.push(symbol);
  }
  return { ok: true, symbols };
}

const SESSION_FILTER_VALUES = new Set<string>([...SCANNER_SESSION_FILTERS, "ANY", "ALL"]);
const EVIDENCE_CATEGORY_SET = new Set<string>(SCANNER_EVIDENCE_CATEGORIES);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numericInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value >= min && value <= max ? value : null;
}

/** Server-side Zod remains authoritative; this is the pure input normalizer. */
export function validateScannerConfigInput(input: unknown): {
  ok: boolean;
  value?: Record<string, unknown>;
  error?: string;
} {
  if (!isPlainObject(input)) {
    return { ok: false, error: "Scanner config must be an object." };
  }
  const source = input;
  const value: Record<string, unknown> = { ...source };
  const errors: string[] = [];

  if (source.enabled !== undefined && typeof source.enabled !== "boolean") {
    errors.push("enabled must be a boolean.");
  }

  const interval = numericInRange(
    source.scanIntervalMinutes,
    SCANNER_CONFIG_LIMITS.minIntervalMinutes,
    SCANNER_CONFIG_LIMITS.maxIntervalMinutes,
  );
  if (source.scanIntervalMinutes !== undefined) {
    if (interval === null || !Number.isInteger(interval)) {
      errors.push(
        `scanIntervalMinutes must be an integer between ${SCANNER_CONFIG_LIMITS.minIntervalMinutes} and ${SCANNER_CONFIG_LIMITS.maxIntervalMinutes}.`,
      );
    } else {
      value.scanIntervalMinutes = interval;
    }
  }

  const minScore = numericInRange(source.minScore, 0, 100);
  if (source.minScore !== undefined) {
    if (minScore === null) errors.push("minScore must be between 0 and 100.");
    else value.minScore = minScore;
  }

  if (source.maxConcurrentScans !== undefined) {
    const concurrent = numericInRange(source.maxConcurrentScans, 1, 16);
    if (concurrent === null || !Number.isInteger(concurrent)) {
      errors.push("maxConcurrentScans must be an integer between 1 and 16.");
    } else {
      value.maxConcurrentScans = concurrent;
    }
  }

  if (source.timeframes !== undefined) {
    if (!Array.isArray(source.timeframes)) {
      errors.push("timeframes must be an array.");
    } else {
      if (source.timeframes.length > SCANNER_CONFIG_LIMITS.maxTimeframesPerScan) {
        errors.push(
          `At most ${SCANNER_CONFIG_LIMITS.maxTimeframesPerScan} timeframes are allowed.`,
        );
      }
      const timeframes = normalizeTimeframes(source.timeframes);
      if (timeframes.length === 0) errors.push("At least one valid timeframe is required.");
      else value.timeframes = timeframes;
    }
  }

  if (source.strategyProfiles !== undefined) {
    if (!Array.isArray(source.strategyProfiles)) {
      errors.push("strategyProfiles must be an array.");
    } else {
      if (source.strategyProfiles.length > SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument) {
        errors.push(
          `At most ${SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument} strategy profiles are allowed.`,
        );
      }
      const profiles = normalizeProfiles(source.strategyProfiles);
      if (profiles.length === 0) errors.push("At least one valid strategy profile is required.");
      else value.strategyProfiles = profiles;
    }
  }

  if (source.sessionFilters !== undefined) {
    if (!Array.isArray(source.sessionFilters)) {
      errors.push("sessionFilters must be an array.");
    } else {
      const sessions: string[] = [];
      for (const filter of source.sessionFilters) {
        const normalized = typeof filter === "string" ? filter.trim().toUpperCase() : "";
        if (!SESSION_FILTER_VALUES.has(normalized)) {
          errors.push(`Unknown session filter: ${String(filter)}.`);
          continue;
        }
        if (!sessions.includes(normalized)) sessions.push(normalized);
      }
      value.sessionFilters = sessions;
    }
  }

  if (source.scoreWeights !== undefined) {
    if (!isPlainObject(source.scoreWeights)) {
      errors.push("scoreWeights must be an object.");
    } else {
      const weights: Record<string, number> = {};
      for (const [key, weight] of Object.entries(source.scoreWeights)) {
        if (!EVIDENCE_CATEGORY_SET.has(key)) {
          errors.push(`Unknown score weight category: ${key}.`);
          continue;
        }
        const number = numericInRange(weight, 0, 100);
        if (number === null) errors.push(`Invalid score weight for ${key}.`);
        else weights[key] = number;
      }
      value.scoreWeights = weights;
    }
  }

  if (source.rankingWeights !== undefined) {
    if (!isPlainObject(source.rankingWeights)) {
      errors.push("rankingWeights must be an object.");
    } else {
      const weights: Record<string, number> = {};
      for (const [key, weight] of Object.entries(source.rankingWeights)) {
        const number = numericInRange(weight, -10, 10);
        if (!EVIDENCE_CATEGORY_SET.has(key) || number === null) {
          errors.push(`Invalid ranking weight for ${key}.`);
          continue;
        }
        weights[key] = number;
      }
      value.rankingWeights = weights;
    }
  }

  for (const key of ["newsFilters", "riskFilters", "alertPrefs"] as const) {
    if (source[key] !== undefined && !isPlainObject(source[key])) {
      errors.push(`${key} must be an object.`);
    }
  }

  if (errors.length > 0) return { ok: false, error: errors.join(" ") };
  return { ok: true, value };
}

/** Exposed for callers that need the registry without importing timeframes.ts. */
export function isScannerTimeframe(value: string): value is Timeframe {
  return parseTimeframe(value) !== null;
}
