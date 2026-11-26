/**
 * Phase 11 — CSV dataset import parsing & validation (spec §5).
 *
 * Pure + deterministic. Parses LOCALLY (never shells out), enforces size/row
 * limits, auto-detects common column layouts (MT5 exports, generic OHLC),
 * validates every numeric field, and produces a preview + quality report
 * BEFORE anything is committed. Unsupported formats fail with USEFUL errors.
 */
import type { Candle } from "./types";
import { validateCandle } from "./data-quality";

export const CSV_MAX_BYTES = 8 * 1024 * 1024; // 8 MB
export const CSV_MAX_ROWS = 150_000;

export interface CsvParseError {
  row: number;
  message: string;
}

export interface CsvParseResult {
  ok: boolean;
  errors: CsvParseError[];
  candles: Candle[];
  mapping: Record<string, string>;
  detectedTimezone: string;
  sampleRows: string[];
  totalRows: number;
}

const CANDIDATE_HEADERS: Record<string, string[]> = {
  time: ["time", "date", "datetime", "timestamp", "gmt time", "local time", "ts"],
  open: ["open", "o"],
  high: ["high", "h"],
  low: ["low", "l"],
  close: ["close", "c", "price"],
  tickVolume: ["tickvol", "tick volume", "tick_volume", "volume", "vol"],
  realVolume: ["real volume", "real_volume"],
  spread: ["spread"],
};

const NUMERIC_RE = /^-?\d+(\.\d+)?$/;

/** Parse "yyyy.MM.dd HH:mm", "yyyy-MM-dd HH:mm[:ss]", ISO, or epoch (s/ms). */
export function parseTimestamp(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  if (/^\d{13}$/.test(s)) return Number(s);
  // MT5-style: 2024.01.05 10:00:00 → ISO-friendly
  const mt5 = s.match(/^(\d{4})\.(\d{2})\.(\d{2})[ T]?(\d{2})?:?(\d{2})?:?(\d{2})?$/);
  if (mt5) {
    const [, y, mo, d, h = "00", mi = "00", se = "00"] = mt5;
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se));
  }
  const iso = Date.parse(s.includes("T") || s.includes("Z") ? s : `${s.replace(" ", "T")}Z`);
  return Number.isNaN(iso) ? null : iso;
}

export interface CsvImportOptions {
  symbol: string;
  timeframe: string;
  /** Interpret naive timestamps in this UTC offset interpretation ("UTC" only supported — documented). */
  timezone?: string;
}

/**
 * Parse CSV text into validated candles. Header required. Duplicates and
 * invalid rows are COLLECTED (row numbers) — nothing crashes; the caller
 * decides whether to proceed (§5: prevent malformed input from crashing).
 */
export function parseCsv(content: string, opts: CsvImportOptions): CsvParseResult {
  const errors: CsvParseError[] = [];
  const text = content.replace(/^\uFEFF/, ""); // strip BOM
  if (text.length > CSV_MAX_BYTES) {
    return {
      ok: false,
      errors: [
        {
          row: 0,
          message: `File exceeds the ${Math.round(CSV_MAX_BYTES / 1024 / 1024)} MB limit.`,
        },
      ],
      candles: [],
      mapping: {},
      detectedTimezone: "UTC",
      sampleRows: [],
      totalRows: 0,
    };
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return {
      ok: false,
      errors: [{ row: 0, message: "CSV must contain a header row and at least one data row." }],
      candles: [],
      mapping: {},
      detectedTimezone: "UTC",
      sampleRows: [],
      totalRows: 0,
    };
  }
  if (lines.length - 1 > CSV_MAX_ROWS) {
    return {
      ok: false,
      errors: [
        {
          row: 0,
          message: `Dataset exceeds the ${CSV_MAX_ROWS.toLocaleString()} row limit — split the file or use a higher timeframe.`,
        },
      ],
      candles: [],
      mapping: {},
      detectedTimezone: "UTC",
      sampleRows: [],
      totalRows: lines.length - 1,
    };
  }
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ""));
  const mapping: Record<string, string> = {};
  for (const [field, candidates] of Object.entries(CANDIDATE_HEADERS)) {
    const idx = headers.findIndex((h) => candidates.includes(h));
    if (idx >= 0) mapping[field] = String(idx);
  }
  for (const required of ["time", "open", "high", "low", "close"]) {
    if (mapping[required] === undefined) {
      return {
        ok: false,
        errors: [
          {
            row: 0,
            message: `Missing required column "${required}". Found headers: ${headers.join(", ")}. Supported names: ${Object.entries(
              CANDIDATE_HEADERS,
            )
              .map(([f, c]) => `${f}: ${c.join("/")}`)
              .join("; ")}.`,
          },
        ],
        candles: [],
        mapping,
        detectedTimezone: "UTC",
        sampleRows: lines.slice(1, 6),
        totalRows: lines.length - 1,
      };
    }
  }
  const candles: Candle[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(",").map((c) => c.trim());
    const get = (field: string) =>
      mapping[field] !== undefined ? cells[Number(mapping[field])] : undefined;
    const time = parseTimestamp(get("time") ?? "");
    const o = Number(get("open"));
    const h = Number(get("high"));
    const l = Number(get("low"));
    const c = Number(get("close"));
    if (time == null) {
      errors.push({ row: i + 1, message: `unparseable timestamp "${get("time")}"` });
      continue;
    }
    if (![o, h, l, c].every((n) => Number.isFinite(n) && n > 0)) {
      errors.push({ row: i + 1, message: "non-numeric or non-positive OHLC" });
      continue;
    }
    const tickRaw = get("tickVolume");
    const realRaw = get("realVolume");
    const spreadRaw = get("spread");
    const candle: Candle = {
      time,
      open: o,
      high: h,
      low: l,
      close: c,
      tickVolume: tickRaw && NUMERIC_RE.test(tickRaw) ? Number(tickRaw) : null,
      realVolume: realRaw && NUMERIC_RE.test(realRaw) ? Number(realRaw) : null,
      spread: spreadRaw && NUMERIC_RE.test(spreadRaw) ? Number(spreadRaw) : null,
    };
    if (validateCandle(candle) !== null) {
      errors.push({ row: i + 1, message: validateCandle(candle)! });
      continue;
    }
    candles.push(candle);
  }
  candles.sort((a, b) => a.time - b.time);
  return {
    ok: errors.length < (lines.length - 1) * 0.5, // reject when >50% of rows are invalid
    errors: errors.slice(0, 100),
    candles,
    mapping,
    detectedTimezone: opts.timezone ?? "UTC",
    sampleRows: lines.slice(1, 6),
    totalRows: lines.length - 1,
  };
}
