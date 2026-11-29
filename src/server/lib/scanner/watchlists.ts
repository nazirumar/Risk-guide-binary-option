import { db } from "@/lib/db";
import { SCANNER_CONFIG_LIMITS } from "@/lib/scanner/defaults";
import { normalizeSymbol } from "@/lib/scanner/filters";
import { watchlistSchema } from "./guards";
import { serializeWatchlist } from "./serialize";

export async function createScannerWatchlist(userId: string, input: unknown) {
  const parsed = watchlistSchema.parse(input ?? {});
  const count = await db.scannerWatchlist.count({ where: { userId } });
  if (count >= SCANNER_CONFIG_LIMITS.maxWatchlistsPerUser) {
    throw new Error(`Watchlist limit reached (${SCANNER_CONFIG_LIMITS.maxWatchlistsPerUser})`);
  }
  const instruments = Array.from(
    new Set(parsed.instruments.map((s) => normalizeSymbol(s)).filter(Boolean)),
  ).slice(0, SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist);
  const row = await db.scannerWatchlist.create({
    data: {
      userId,
      name: parsed.name,
      description: parsed.description ?? null,
      enabled: parsed.enabled ?? true,
      settings: (parsed.settings ?? {}) as any,
      instruments: { create: instruments.map((symbol, position) => ({ symbol, position })) },
    },
    include: { instruments: true },
  });
  return serializeWatchlist(row);
}

export async function updateScannerWatchlist(userId: string, watchlistId: string, input: unknown) {
  const owned = await db.scannerWatchlist.findFirst({ where: { id: watchlistId, userId } });
  if (!owned) return null;
  const parsed = watchlistSchema.partial().parse(input ?? {});
  const row = await db.scannerWatchlist.update({
    where: { id: owned.id },
    data: {
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.description !== undefined ? { description: parsed.description } : {}),
      ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
      ...(parsed.settings !== undefined ? { settings: parsed.settings as any } : {}),
    },
    include: {
      instruments: { orderBy: [{ pinned: "desc" }, { position: "asc" }, { symbol: "asc" }] },
    },
  });
  return serializeWatchlist(row);
}

export async function deleteScannerWatchlist(userId: string, watchlistId: string) {
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return false;
  await db.scannerWatchlist.delete({ where: { id: owned.id } });
  return true;
}

export async function addScannerWatchlistInstrument(
  userId: string,
  watchlistId: string,
  symbol: string,
) {
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    include: { instruments: { select: { symbol: true, position: true } } },
  });
  if (!owned) return null;
  const normalized = normalizeSymbol(symbol);
  if (!normalized) throw new Error("Symbol is required");
  if (owned.instruments.some((i) => i.symbol.toUpperCase() === normalized)) {
    throw new Error("Duplicate instrument");
  }
  if (owned.instruments.length >= SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist) {
    throw new Error("Instrument limit reached");
  }
  const position = owned.instruments.reduce((m, i) => Math.max(m, i.position), -1) + 1;
  return db.scannerWatchlistInstrument.create({
    data: { watchlistId: owned.id, symbol: normalized, position },
  });
}

export async function removeScannerWatchlistInstrument(
  userId: string,
  watchlistId: string,
  symbol: string,
) {
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return false;
  await db.scannerWatchlistInstrument.deleteMany({
    where: { watchlistId: owned.id, symbol: normalizeSymbol(symbol) },
  });
  return true;
}

export async function updateScannerWatchlistInstrument(
  userId: string,
  watchlistId: string,
  symbol: string,
  input: unknown,
) {
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return null;
  const inst = await db.scannerWatchlistInstrument.findFirst({
    where: { watchlistId: owned.id, symbol: normalizeSymbol(symbol) },
  });
  if (!inst) return null;
  const parsed = (input ?? {}) as Record<string, unknown>;
  return db.scannerWatchlistInstrument.update({
    where: { id: inst.id },
    data: {
      ...(typeof parsed.pinned === "boolean" ? { pinned: parsed.pinned } : {}),
      ...(typeof parsed.enabled === "boolean" ? { enabled: parsed.enabled } : {}),
      ...(typeof parsed.position === "number" ? { position: Math.floor(parsed.position) } : {}),
      ...(Array.isArray(parsed.strategies) ? { strategies: parsed.strategies as any } : {}),
      ...(Array.isArray(parsed.timeframes) ? { timeframes: parsed.timeframes as any } : {}),
    },
  });
}
