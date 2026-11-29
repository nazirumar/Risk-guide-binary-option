/**
 * Phase 11 — Historical dataset management (spec §4/§5/§17).
 *
 * Datasets are USER-OWNED and carry PROVENANCE (source, mapping, quality
 * report). Candles live in the uniform BacktestCandle store (UTC) whether they
 * came from the Phase 6 MT5 sync or a CSV upload. Nothing is fabricated:
 * validation failures are reported, not repaired (§4).
 */
import { db } from "@/lib/db";
import type { Candle, Timeframe } from "@/lib/backtesting/types";
import { TIMEFRAMES } from "@/lib/backtesting/types";
import {
  datasetChecksum,
  validateCandleSet,
  type DataQualityReport,
} from "@/lib/backtesting/data-quality";
import { CSV_MAX_ROWS, parseCsv } from "@/lib/backtesting/csv";

export const MAX_CANDLES_PER_DATASET = CSV_MAX_ROWS;
const CHUNK = 5000;

export interface DatasetSummary {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  source: string;
  status: string;
  candleCount: number;
  fromDate: string | null;
  toDate: string | null;
  qualityReport: DataQualityReport | null;
  archived: boolean;
  createdAt: string;
  checksum: string;
}

/** Parse CSV text → validated candles + quality (NO DB write — preview step). */
export function previewCsv(content: string, symbol: string, timeframe: Timeframe) {
  const parse = parseCsv(content, { symbol, timeframe });
  const quality = parse.candles.length > 0 ? validateCandleSet(parse.candles, timeframe) : null;
  return { parse, quality };
}

/** Commit a parsed CSV dataset (idempotent by checksum; §18). */
export async function importCsvDataset(args: {
  userId: string;
  name: string;
  symbol: string;
  timeframe: Timeframe;
  content: string;
}): Promise<{
  ok: boolean;
  message: string;
  datasetId?: string;
  quality?: DataQualityReport;
  errors?: { row: number; message: string }[];
}> {
  const { parse, quality } = previewCsv(args.content, args.symbol, args.timeframe);
  if (parse.candles.length === 0) {
    return {
      ok: false,
      message: "No valid candles parsed — see the errors.",
      errors: parse.errors,
    };
  }
  if (!parse.ok) {
    return {
      ok: false,
      message: `Too many invalid rows (${parse.errors.length}+). Fix the file and retry.`,
      errors: parse.errors,
    };
  }
  const checksum = datasetChecksum(args.symbol, args.timeframe, parse.candles);
  const existing = await db.backtestDataset.findFirst({ where: { userId: args.userId, checksum } });
  if (existing) {
    return {
      ok: false,
      message: `An identical dataset already exists ("${existing.name}") — duplicate import rejected.`,
      datasetId: existing.id,
    };
  }
  const duplicateName = await db.backtestDataset.findUnique({
    where: { userId_name: { userId: args.userId, name: args.name } },
  });
  if (duplicateName) {
    return { ok: false, message: `You already have a dataset named "${args.name}".` };
  }
  const dataset = await db.backtestDataset.create({
    data: {
      userId: args.userId,
      name: args.name,
      symbol: args.symbol,
      timeframe: args.timeframe,
      source: "CSV_IMPORT",
      sourceDetail: JSON.parse(
        JSON.stringify({
          mapping: parse.mapping,
          detectedTimezone: parse.detectedTimezone,
          rejectedRows: parse.errors.length,
          totalRows: parse.totalRows,
        }),
      ),
      status: "READY",
      candleCount: parse.candles.length,
      fromDate: new Date(parse.candles[0].time),
      toDate: new Date(parse.candles[parse.candles.length - 1].time),
      qualityReport: quality ? JSON.parse(JSON.stringify(quality)) : null,
      checksum,
    },
  });
  await insertCandles(dataset.id, parse.candles);
  return {
    ok: true,
    message: `Imported ${parse.candles.length} candles (${quality?.significantGaps ?? 0} significant gaps).`,
    datasetId: dataset.id,
    quality: quality ?? undefined,
    errors: parse.errors,
  };
}

/** Copy MT5 candles (Phase 6 sync rows) into a dataset — REUSES the pipeline (§4/§5). */
export async function importMt5Dataset(args: {
  userId: string;
  connectionId: string;
  name: string;
  symbol: string;
  timeframe: Timeframe;
  startDate: string;
  endDate: string;
}): Promise<{ ok: boolean; message: string; datasetId?: string; quality?: DataQualityReport }> {
  if (!TIMEFRAMES.includes(args.timeframe)) return { ok: false, message: "Unsupported timeframe." };
  const connection = await db.mt5Connection.findFirst({
    where: { id: args.connectionId, userId: args.userId },
  });
  if (!connection) return { ok: false, message: "MT5 connection not found (or not yours)." };
  const start = new Date(args.startDate);
  const end = new Date(args.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) {
    return { ok: false, message: "Invalid date range." };
  }
  const rows = await db.mt5Candle.findMany({
    where: {
      connectionId: args.connectionId,
      userId: args.userId,
      symbol: args.symbol,
      timeframe: args.timeframe,
      time: { gte: start, lte: end },
    },
    orderBy: { time: "asc" },
    take: MAX_CANDLES_PER_DATASET,
  });
  if (rows.length === 0) {
    return {
      ok: false,
      message: `No MT5 candles for ${args.symbol} ${args.timeframe} in that range on this connection. Sync historical data first (M5 covers 90 days; H1 and daily cover 2 years).`,
    };
  }
  const candles: Candle[] = rows.map((r) => ({
    time: r.time.getTime(),
    open: Number(r.open.toString()),
    high: Number(r.high.toString()),
    low: Number(r.low.toString()),
    close: Number(r.close.toString()),
    tickVolume: r.tickVolume,
    spread: r.spread,
  }));
  const quality = validateCandleSet(candles, args.timeframe);
  const checksum = datasetChecksum(args.symbol, args.timeframe, candles);
  const existing = await db.backtestDataset.findFirst({ where: { userId: args.userId, checksum } });
  if (existing) {
    return {
      ok: false,
      message: `An identical dataset already exists ("${existing.name}").`,
      datasetId: existing.id,
    };
  }
  const duplicateName = await db.backtestDataset.findUnique({
    where: { userId_name: { userId: args.userId, name: args.name } },
  });
  if (duplicateName) {
    return { ok: false, message: `You already have a dataset named "${args.name}".` };
  }
  const dataset = await db.backtestDataset.create({
    data: {
      userId: args.userId,
      name: args.name,
      symbol: args.symbol,
      timeframe: args.timeframe,
      source: "MT5_SYNC",
      sourceDetail: JSON.parse(
        JSON.stringify({
          connectionId: args.connectionId,
          requestedRange: [args.startDate, args.endDate],
        }),
      ),
      connectionId: args.connectionId,
      status: "READY",
      candleCount: candles.length,
      fromDate: new Date(candles[0].time),
      toDate: new Date(candles[candles.length - 1].time),
      qualityReport: JSON.parse(JSON.stringify(quality)),
      checksum,
    },
  });
  await insertCandles(dataset.id, candles);
  return {
    ok: true,
    message: `Copied ${candles.length} MT5 candles into dataset "${args.name}".`,
    datasetId: dataset.id,
    quality,
  };
}

async function insertCandles(datasetId: string, candles: Candle[]): Promise<void> {
  for (let i = 0; i < candles.length; i += CHUNK) {
    const chunk = candles.slice(i, i + CHUNK).map((c) => ({
      datasetId,
      time: new Date(c.time),
      open: c.open.toString(),
      high: c.high.toString(),
      low: c.low.toString(),
      close: c.close.toString(),
      tickVolume: c.tickVolume ?? null,
      realVolume: c.realVolume ?? null,
      spread: c.spread != null ? Math.round(c.spread) : null,
    }));
    await db.backtestCandle.createMany({ data: chunk, skipDuplicates: true });
  }
}

/** Load candles for a run/replay (ownership-checked, ordered, capped). */
export async function loadCandles(args: {
  userId: string;
  datasetId: string;
  startDate?: string;
  endDate?: string;
  maxCandles?: number;
}): Promise<{
  ok: boolean;
  message?: string;
  candles: Candle[];
  dataset?: {
    id: string;
    symbol: string;
    timeframe: string;
    source: string;
    qualityReport: DataQualityReport | null;
  };
}> {
  const dataset = await db.backtestDataset.findFirst({
    where: { id: args.datasetId, userId: args.userId, archived: false },
  });
  if (!dataset) return { ok: false, message: "Dataset not found (or not yours).", candles: [] };
  const where: Record<string, unknown> = { datasetId: dataset.id };
  if (args.startDate && !Number.isNaN(new Date(args.startDate).getTime()))
    where.time = { ...((where.time as object) ?? {}), gte: new Date(args.startDate) };
  if (args.endDate && !Number.isNaN(new Date(args.endDate).getTime()))
    where.time = { ...((where.time as object) ?? {}), lte: new Date(args.endDate) };
  const rows = await db.backtestCandle.findMany({
    where: where as never,
    orderBy: { time: "asc" },
    take: args.maxCandles ?? MAX_CANDLES_PER_DATASET,
  });
  const candles: Candle[] = rows.map((r) => ({
    time: r.time.getTime(),
    open: Number(r.open.toString()),
    high: Number(r.high.toString()),
    low: Number(r.low.toString()),
    close: Number(r.close.toString()),
    tickVolume: r.tickVolume,
    realVolume: r.realVolume,
    spread: r.spread,
  }));
  return {
    ok: true,
    candles,
    dataset: {
      id: dataset.id,
      symbol: dataset.symbol,
      timeframe: dataset.timeframe,
      source: dataset.source,
      qualityReport: (dataset.qualityReport as DataQualityReport | null) ?? null,
    },
  };
}

export async function listDatasets(userId: string): Promise<DatasetSummary[]> {
  const rows = await db.backtestDataset.findMany({
    where: { userId, archived: false },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((d) => ({
    id: d.id,
    name: d.name,
    symbol: d.symbol,
    timeframe: d.timeframe,
    source: d.source,
    status: d.status,
    candleCount: d.candleCount,
    fromDate: d.fromDate?.toISOString() ?? null,
    toDate: d.toDate?.toISOString() ?? null,
    qualityReport: (d.qualityReport as DataQualityReport | null) ?? null,
    archived: d.archived,
    createdAt: d.createdAt.toISOString(),
    checksum: d.checksum,
  }));
}

/** Safe delete: cascade removes candles; runs referencing the dataset block deletion. */
export async function deleteDataset(
  userId: string,
  datasetId: string,
): Promise<{ ok: boolean; message: string }> {
  const dataset = await db.backtestDataset.findFirst({ where: { id: datasetId, userId } });
  if (!dataset) return { ok: false, message: "Dataset not found (or not yours)." };
  const runCount = await db.backtestRun.count({ where: { datasetId } });
  if (runCount > 0) {
    return {
      ok: false,
      message: `Dataset is used by ${runCount} backtest run(s) — delete those runs first.`,
    };
  }
  await db.backtestCandle.deleteMany({ where: { datasetId } });
  await db.backtestDataset.delete({ where: { id: datasetId } });
  return { ok: true, message: "Dataset removed." };
}
