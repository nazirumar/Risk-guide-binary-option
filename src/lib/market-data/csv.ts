/**
 * Phase 16 — CSV historical-data provider: parse + validate + preview (§5C).
 * Pure + deterministic. Malicious-input safe: bounded size/rows, strict
 * numeric parsing, duplicate/missing-interval detection, NO code execution.
 */
import { parseTimeframe, type Candle, type Timeframe, timeframeMinutes } from "./timeframes";
import { validateCandles, type QualityReport } from "./quality";
import { mapBrokerSymbol } from "./instruments";

export const CSV_MAX_BYTES = 20 * 1024 * 1024; // 20 MB — bounded memory (§20)
export const CSV_MAX_ROWS = 500_000;

export interface CsvParseResult {
  ok: boolean;
  error: string | null;
  headers: string[];
  delimiter: "," | ";" | "\t";
  rows: ParsedRow[];
  truncated: boolean;
}

export interface ParsedRow {
  /** 1-based source row number (header = 0). */
  line: number;
  time: Date | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  rawTime: string;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/;
const SLASH_RE = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/;

/** Parse a timestamp as UTC (§10 — store UTC; display tz is a UI concern). */
export function parseTimestamp(raw: string): Date | null {
  const v = raw.trim();
  let m = ISO_RE.exec(v);
  if (m) {
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0));
  }
  m = SLASH_RE.exec(v);
  if (m) {
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0));
  }
  // MT5 style: 2026.11.26 00:00:00
  const dot = /^(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (dot)
    return new Date(
      Date.UTC(+dot[1], +dot[2] - 1, +dot[3], +dot[4], +dot[5], dot[6] ? +dot[6] : 0),
    );
  const epoch = Number(v);
  if (Number.isFinite(epoch) && epoch > 1_000_000_000 && epoch < 4_000_000_000)
    return new Date(epoch * 1000);
  return null;
}

function num(raw: string): number | null {
  if (raw == null) return null;
  const v = Number(raw.trim().replace(/"/g, ""));
  return Number.isFinite(v) ? v : null;
}

function detectDelimiter(line: string): "," | ";" | "\t" {
  const counts: Array<["," | ";" | "\t", number]> = [
    [",", (line.match(/,/g) ?? []).length],
    [";", (line.match(/;/g) ?? []).length],
    ["\t", (line.match(/\t/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

/** Column-role detection from the header row (§5C: date/OHLC/volume). */
export function detectColumns(headers: string[]): {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
} | null {
  const lower = headers.map((h) => h.trim().toLowerCase());
  const find = (...names: string[]): number =>
    lower.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const time = find("time", "date", "datetime", "timestamp", "gmt", "local");
  const open = find("open");
  const high = find("high");
  const low = find("low");
  const close = find("close");
  const volume = find("volume", "tickvol", "vol");
  if (time < 0 || open < 0 || high < 0 || low < 0 || close < 0) return null;
  return { time, open, high, low, close, volume: volume >= 0 ? volume : null };
}

/**
 * Parse CSV text (bounded). Handles quoted fields minimally; never executes
 * anything from the file (§19 malicious CSV).
 */
export function parseCsv(text: string): CsvParseResult {
  if (text.length > CSV_MAX_BYTES)
    return {
      ok: false,
      error: `file exceeds ${CSV_MAX_BYTES / 1024 / 1024} MB limit`,
      headers: [],
      delimiter: ",",
      rows: [],
      truncated: true,
    };
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2)
    return {
      ok: false,
      error: "need a header row + at least one data row",
      headers: [],
      delimiter: ",",
      rows: [],
      truncated: false,
    };
  const delimiter = detectDelimiter(lines[0]);
  const headers = lines[0].split(delimiter).map((h) => h.trim().replace(/^"|"$/g, ""));
  const cols = detectColumns(headers);
  if (!cols)
    return {
      ok: false,
      error: `unrecognized columns — need date/time + open/high/low/close (found: ${headers.join(", ")})`,
      headers,
      delimiter,
      rows: [],
      truncated: false,
    };
  const rows: ParsedRow[] = [];
  let truncated = false;
  for (let i = 1; i < lines.length; i++) {
    if (rows.length >= CSV_MAX_ROWS) {
      truncated = true;
      break;
    }
    const cells = lines[i].split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ""));
    rows.push({
      line: i + 1,
      time: parseTimestamp(cells[cols.time] ?? ""),
      open: num(cells[cols.open] ?? ""),
      high: num(cells[cols.high] ?? ""),
      low: num(cells[cols.low] ?? ""),
      close: num(cells[cols.close] ?? ""),
      volume: cols.volume != null ? num(cells[cols.volume] ?? "") : null,
      rawTime: cells[cols.time] ?? "",
    });
  }
  return { ok: true, error: null, headers, delimiter, rows, truncated };
}

export interface CsvValidationResult {
  parse: CsvParseResult;
  symbol: string;
  canonical: string | null;
  mappingConfidence: string;
  timeframe: Timeframe | null;
  candles: Candle[];
  duplicateRows: number;
  invalidTimestamps: number;
  missingNumericCells: number;
  quality: QualityReport | null;
  preview: Candle[];
  importable: boolean;
  blockers: string[];
}

/**
 * Full validation pipeline for a CSV import (§5C list): timestamps, OHLC
 * values, symbol, timeframe, duplicates (in-file), missing intervals, invalid
 * values → preview (first 50 candles) + importable verdict with blockers.
 */
export function validateCsvImport(
  text: string,
  opts: { symbol: string; timeframe: string; expectedGapMinutes?: number[] },
): CsvValidationResult {
  const parse = parseCsv(text);
  const blockers: string[] = [];
  if (!parse.ok) {
    return {
      parse,
      symbol: opts.symbol,
      canonical: null,
      mappingConfidence: "UNVERIFIED",
      timeframe: null,
      candles: [],
      duplicateRows: 0,
      invalidTimestamps: 0,
      missingNumericCells: 0,
      quality: null,
      preview: [],
      importable: false,
      blockers: [parse.error ?? "parse failed"],
    };
  }
  const mapping = mapBrokerSymbol(opts.symbol);
  const timeframe = parseTimeframe(opts.timeframe);
  if (!mapping.canonical)
    blockers.push(
      `symbol "${opts.symbol}" not mapped to a canonical instrument (${mapping.reason})`,
    );
  if (!timeframe) blockers.push(`unknown timeframe "${opts.timeframe}"`);
  const candles: Candle[] = [];
  let invalidTimestamps = 0;
  let missingNumericCells = 0;
  for (const r of parse.rows) {
    if (r.time == null) {
      invalidTimestamps++;
      continue;
    }
    if (r.open == null || r.high == null || r.low == null || r.close == null) {
      missingNumericCells++;
      continue;
    }
    candles.push({
      time: r.time,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume ?? undefined,
    });
  }
  if (invalidTimestamps > 0)
    blockers.push(
      `${invalidTimestamps} row(s) with unparseable timestamps (expect UTC YYYY-MM-DD HH:MM or epoch seconds)`,
    );
  if (missingNumericCells > 0) blockers.push(`${missingNumericCells} row(s) missing OHLC values`);
  // In-file duplicate timestamps (duplicate candle detection §10).
  const seen = new Set<number>();
  let duplicateRows = 0;
  for (const c of candles) {
    if (seen.has(c.time.getTime())) duplicateRows++;
    else seen.add(c.time.getTime());
  }
  if (duplicateRows > 0)
    blockers.push(
      `${duplicateRows} duplicate timestamp(s) — de-duplicate before import (later import rows overwrite earlier ones per batch)`,
    );
  const quality =
    candles.length > 0
      ? validateCandles(candles, timeframe ?? "M1", {
          closureGapMinutes: opts.expectedGapMinutes ?? [
            timeframeMinutes(timeframe ?? "M1") * 60 * 64,
          ],
        })
      : null;
  if (quality && quality.status === "INVALID")
    blockers.push(
      `data quality INVALID — ${quality.issues
        .filter((i) => i.severity === "ERROR")
        .slice(0, 5)
        .map((i) => i.reason)
        .join("; ")}`,
    );
  if (parse.truncated) blockers.push(`file truncated at ${CSV_MAX_ROWS} rows — split the file`);
  return {
    parse,
    symbol: opts.symbol,
    canonical: mapping.canonical,
    mappingConfidence: mapping.confidence,
    timeframe,
    candles,
    duplicateRows,
    invalidTimestamps,
    missingNumericCells,
    quality,
    preview: candles.slice(0, 50),
    importable: blockers.length === 0 && candles.length > 0,
    blockers,
  };
}
