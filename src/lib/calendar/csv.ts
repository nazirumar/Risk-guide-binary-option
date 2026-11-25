/**
 * Phase 8 — Validated economic-events CSV import (spec §3/§4/§10).
 *
 * Strict, deterministic parsing: every row is validated INDEPENDENTLY, bad
 * rows are reported (never silently dropped), timestamps must carry an
 * explicit UTC offset (naive datetimes are rejected — DST safety, §4), and
 * numeric values are stored as decimal STRINGS without interpretation.
 * Duplicate keys are deterministic (name+currency+scheduledAt) so re-imports
 * are idempotent upserts, not duplicates.
 */
import { createHash } from "node:crypto";
import type {
  CalendarProviderEvent,
  EconomicCategory,
  EconomicEventStatus,
  EconomicImpact,
} from "./types";
import { ECONOMIC_CATEGORIES } from "./types";

export interface EconomicCsvRowError {
  line: number;
  message: string;
}

export interface EconomicCsvImportResult {
  ok: boolean;
  events: (CalendarProviderEvent & { provider: string })[];
  errors: EconomicCsvRowError[];
  skippedEmpty: number;
}

const EXPECTED_HEADER = [
  "name",
  "country",
  "currency",
  "scheduledat",
  "impact",
  "previous",
  "forecast",
  "actual",
  "unit",
  "status",
  "category",
  "description",
] as const;

const IMPACTS = new Set(["LOW", "MEDIUM", "HIGH", "UNKNOWN"]);
const STATUSES = new Set([
  "SCHEDULED",
  "UPCOMING",
  "RELEASED",
  "DELAYED",
  "CANCELLED",
  "REVISED",
  "UNKNOWN",
]);

/** RFC-4180-ish single-line CSV parser (quotes, escaped quotes, commas). */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Strict ISO-8601 with EXPLICIT offset (Z or ±HH:MM) — no naive datetimes. */
function parseStrictUtc(value: string): Date | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return null;
  }
  const iso = trimmed.replace(" ", "T");
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function decimalString(value: string): string | null {
  const t = value.trim();
  if (t === "") return null;
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return null; // store raw decimals only
  return t;
}

function normalizeCategory(raw: string): EconomicCategory | null {
  const up = raw.trim().toUpperCase();
  if (up === "") return null;
  if ((ECONOMIC_CATEGORIES as readonly string[]).includes(up)) return up as EconomicCategory;
  return null;
}

/** Deterministic dedupe key for CSV rows (idempotent re-imports, §10). */
export function csvProviderEventId(
  eventName: string,
  currency: string,
  scheduledAtIsoUtc: string,
): string {
  const h = createHash("sha256")
    .update(`${eventName}|${currency}|${scheduledAtIsoUtc}`)
    .digest("hex");
  return `csv-${h.slice(0, 24)}`;
}

/**
 * Parse an economic-events CSV. Header (first non-empty line) must contain at
 * least: name, country, currency, scheduledAt, impact. Extra columns ignored.
 */
export function parseEconomicEventsCsv(text: string, provider = "CSV"): EconomicCsvImportResult {
  const errors: EconomicCsvRowError[] = [];
  const events: (CalendarProviderEvent & { provider: string })[] = [];
  let skippedEmpty = 0;

  const lines = text.split(/\r?\n/);
  let headerIdx = -1;
  let columns: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    if (cells.every((c) => c === "")) {
      skippedEmpty++;
      continue;
    }
    columns = cells.map((c) => c.replace(/^\uFEFF/, "").toLowerCase());
    headerIdx = i;
    break;
  }
  if (headerIdx === -1) {
    return {
      ok: false,
      events,
      errors: [{ line: 0, message: "Empty CSV — no header row found." }],
      skippedEmpty,
    };
  }
  const required = ["name", "country", "currency", "scheduledat", "impact"];
  for (const col of required) {
    if (!columns.includes(col)) {
      return {
        ok: false,
        events,
        errors: [
          {
            line: headerIdx + 1,
            message: `Missing required column "${col}". Expected columns: ${EXPECTED_HEADER.join(", ")}.`,
          },
        ],
        skippedEmpty,
      };
    }
  }
  const idx = (name: string) => columns.indexOf(name);

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const lineNo = i + 1;
    if (lines[i].trim() === "") {
      skippedEmpty++;
      continue;
    }
    const cells = splitCsvLine(lines[i]);
    const get = (name: string) => (idx(name) >= 0 ? (cells[idx(name)] ?? "") : "");

    const eventName = get("name");
    const country = get("country");
    const currency = get("currency").toUpperCase();
    const impactRaw = get("impact").toUpperCase();
    const statusRaw = get("status").toUpperCase() || "SCHEDULED";
    const scheduledRaw = get("scheduledat");

    if (!eventName) errors.push({ line: lineNo, message: "Missing event name." });
    if (!country) errors.push({ line: lineNo, message: "Missing country." });
    if (!/^[A-Z]{3}$/.test(currency))
      errors.push({
        line: lineNo,
        message: `Invalid currency "${currency}" — expected a 3-letter ISO code.`,
      });
    if (!IMPACTS.has(impactRaw))
      errors.push({
        line: lineNo,
        message: `Invalid impact "${impactRaw}" — expected LOW/MEDIUM/HIGH/UNKNOWN.`,
      });
    if (!STATUSES.has(statusRaw))
      errors.push({
        line: lineNo,
        message: `Invalid status "${statusRaw}" — expected SCHEDULED/UPCOMING/RELEASED/DELAYED/CANCELLED/REVISED/UNKNOWN.`,
      });

    const scheduled = parseStrictUtc(scheduledRaw);
    if (scheduled == null) {
      errors.push({
        line: lineNo,
        message: `Invalid timestamp "${scheduledRaw}" — use ISO-8601 WITH an explicit UTC offset (e.g. 2026-12-01T13:30:00Z or +05:30).`,
      });
    }

    if (errors.some((e) => e.line === lineNo)) continue;

    const previous = decimalString(get("previous"));
    const forecast = decimalString(get("forecast"));
    const actual = decimalString(get("actual"));
    if (get("previous") && previous == null)
      errors.push({
        line: lineNo,
        message: `Previous value "${get("previous")}" is not a plain decimal number.`,
      });
    if (get("forecast") && forecast == null)
      errors.push({
        line: lineNo,
        message: `Forecast value "${get("forecast")}" is not a plain decimal number.`,
      });
    if (get("actual") && actual == null)
      errors.push({
        line: lineNo,
        message: `Actual value "${get("actual")}" is not a plain decimal number.`,
      });
    if (errors.some((e) => e.line === lineNo)) continue;

    const scheduledIso = (scheduled as Date).toISOString();
    const affected = get("affectedinstruments")
      .split(/[;|]/)
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0);

    events.push({
      provider,
      providerEventId: csvProviderEventId(eventName, currency, scheduledIso),
      eventName,
      country,
      currency,
      scheduledAt: scheduledIso,
      impact: impactRaw as EconomicImpact,
      previousValue: previous,
      forecastValue: forecast,
      actualValue: actual,
      unit: get("unit") || null,
      status: statusRaw as EconomicEventStatus,
      category: normalizeCategory(get("category")),
      affectedInstruments: affected,
      description: get("description") || null,
      sourceUpdatedAt: null,
    });
  }

  return { ok: errors.length === 0, events, errors, skippedEmpty };
}

/** CSV template for the UI download (documented in the setup doc). */
export const ECONOMIC_EVENTS_CSV_TEMPLATE = [
  "name,country,currency,scheduledAt,impact,previous,forecast,actual,unit,status,category,description",
  "Fed Interest Rate Decision,United States,USD,2026-12-09T19:00:00Z,HIGH,4.50,4.25,,%,SCHEDULED,INTEREST_RATE,FOMC rate decision",
  "US CPI y/y,United States,USD,2026-12-10T13:30:00Z,HIGH,2.8,2.7,,%,SCHEDULED,CPI,Headline CPI year-over-year",
  "UK Retail Sales m/m,United Kingdom,GBP,2026-12-18T09:30:00Z,MEDIUM,0.1,0.2,,%,SCHEDULED,RETAIL_SALES,",
].join("\n");
