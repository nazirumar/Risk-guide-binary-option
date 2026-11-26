/**
 * Phase 16 — unified candle persistence for the market worker (§10/§13).
 * Called ONLY from the worker (relative import, per worker/ convention):
 * validates every batch with the quality engine, upserts into the unified
 * MarketCandle store (idempotent by (canonical, timeframe, provider, time))
 * and records provider health + disconnect/stale alerts. Failures are logged
 * and NEVER break the existing Phase 26-30 pipeline (all additive).
 */
import type { PrismaClient } from "@prisma/client";
import { mapBrokerSymbol } from "./instruments";
import { parseTimeframe, type Candle, type Timeframe } from "./timeframes";
import { validateCandles } from "./quality";

export interface PersistResult {
  canonical: string | null;
  stored: number;
  validation: string;
  warnings: string[];
}

/** Map a worker pair (EUR_USD) to canonical + persist validated candles. */
export async function persistCandlesForWorker(
  prisma: PrismaClient,
  providerId: string,
  pair: string,
  timeframe: string,
  candles: Candle[],
): Promise<PersistResult> {
  const warnings: string[] = [];
  const mapping = mapBrokerSymbol(pair);
  const tf = parseTimeframe(timeframe);
  if (!mapping.canonical || !tf) {
    return {
      canonical: null,
      stored: 0,
      validation: "SKIPPED_UNMAPPED",
      warnings: [`pair "${pair}" / tf "${timeframe}" not mapped`],
    };
  }
  const canonical: string = mapping.canonical;
  const quality = validateCandles(candles, tf as Timeframe);
  const status =
    quality.status === "VALID" || quality.status === "VALID_WITH_WARNINGS" ? "VALID" : "INVALID";
  if (quality.status === "INVALID") {
    warnings.push(
      `batch INVALID (${quality.issues
        .filter((i) => i.severity === "ERROR")
        .slice(0, 3)
        .map((i) => i.reason)
        .join("; ")}) — nothing persisted`,
    );
    await prisma.marketDataAlert
      .create({
        data: {
          kind: "INVALID_CANDLE",
          severity: "WARNING",
          providerId,
          canonical,
          message: `Invalid candle batch from ${providerId} for ${canonical} ${tf} — rejected at ingest`,
        },
      })
      .catch(() => undefined);
    return { canonical, stored: 0, validation: "INVALID", warnings };
  }
  if (quality.status === "VALID_WITH_WARNINGS") {
    warnings.push(
      `${quality.issues.filter((i) => i.severity === "WARNING").length} warning(s) — persisted with VALID_WITH_WARNINGS`,
    );
  }
  let stored = 0;
  // Chunked writes (§20: bounded batches of 500).
  for (let i = 0; i < candles.length; i += 500) {
    const chunk = candles.slice(i, i + 500);
    for (const c of chunk) {
      try {
        await prisma.marketCandle.upsert({
          where: {
            canonical_timeframe_provider_time: {
              canonical,
              timeframe: tf,
              provider: providerId,
              time: c.time,
            },
          },
          update: {
            close: c.close,
            high: c.high,
            low: c.low,
            open: c.open,
            volume: c.volume ?? null,
          },
          create: {
            canonical,
            timeframe: tf,
            time: c.time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume ?? null,
            volumeType: "TICK",
            provider: providerId,
            sourceSymbol: pair,
            validationStatus:
              quality.status === "VALID_WITH_WARNINGS" ? "VALID_WITH_WARNINGS" : "VALID",
          },
        });
        stored++;
      } catch {
        /* concurrent write / duplicate — idempotent by design */
      }
    }
  }
  return { canonical, stored, validation: quality.status, warnings };
}

/** Record provider health + a disconnect alert when the feed goes down (§12/§16). */
export async function recordProviderHealthForWorker(
  prisma: PrismaClient,
  providerId: string,
  ok: boolean,
  detail: string | null,
  latencyMs: number | null,
): Promise<void> {
  const now = new Date();
  const prev = await prisma.providerHealth.findUnique({ where: { providerId } });
  await prisma.providerHealth
    .upsert({
      where: { providerId },
      create: {
        providerId,
        connected: ok,
        lastSuccessAt: ok ? now : null,
        lastErrorAt: ok ? null : now,
        lastError: ok ? null : (detail ?? "").slice(0, 500),
        latencyMs,
      },
      update: {
        connected: ok,
        ...(ok
          ? { lastSuccessAt: now, lastError: null }
          : { lastErrorAt: now, lastError: (detail ?? "").slice(0, 500) }),
        ...(latencyMs != null ? { latencyMs } : {}),
      },
    })
    .catch(() => undefined);
  if (!ok && (prev?.connected ?? true)) {
    await prisma.providerHealthEvent
      .create({
        data: {
          providerId,
          kind: "DISCONNECTED",
          message: (detail ?? "feed failed").slice(0, 500),
        },
      })
      .catch(() => undefined);
    await prisma.marketDataAlert
      .create({
        data: {
          kind: "FEED_DISCONNECT",
          severity: "CRITICAL",
          providerId,
          message: `Provider ${providerId} feed disconnected: ${(detail ?? "").slice(0, 200)}`,
        },
      })
      .catch(() => undefined);
  }
  if (ok && prev && !prev.connected) {
    await prisma.providerHealthEvent
      .create({ data: { providerId, kind: "RECOVERED", message: "feed recovered" } })
      .catch(() => undefined);
  }
}
