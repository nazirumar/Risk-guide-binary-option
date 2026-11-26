/**
 * Phase 10 — Position monitor (spec §4B).
 *
 * Pure + deterministic diff of the current MT5 position list against the
 * previous snapshot. A MISSING stop-loss is reported as "unknown protection" —
 * it is NEVER treated as zero risk (§4B). No order/closing actions exist here.
 */
import type { Detection, MonitoredPosition } from "./types";
import type { MonitoringRuleThresholds } from "./rules";

const r2 = (n: number) => Math.round(n * 100) / 100;

function sameProtection(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(a - b) < 1e-8;
}

/** Progress toward the stop: 0–100+% of the entry→SL distance consumed. */
export function stopProximityPercent(p: MonitoredPosition): number | null {
  if (p.currentPrice == null || p.stopLoss == null) return null;
  const denom = p.direction === "BUY" ? p.entryPrice - p.stopLoss : p.stopLoss - p.entryPrice;
  const travelled =
    p.direction === "BUY" ? p.entryPrice - p.currentPrice : p.currentPrice - p.entryPrice;
  if (denom <= 0) return null; // SL on the wrong side / zero distance — invalid geometry
  return r2((travelled / denom) * 100);
}

/** Progress toward the target: 0–100+% of the entry→TP distance consumed. */
export function targetProximityPercent(p: MonitoredPosition): number | null {
  if (p.currentPrice == null || p.takeProfit == null) return null;
  const denom = p.direction === "BUY" ? p.takeProfit - p.entryPrice : p.entryPrice - p.takeProfit;
  const travelled =
    p.direction === "BUY" ? p.currentPrice - p.entryPrice : p.entryPrice - p.currentPrice;
  if (denom <= 0) return null;
  return r2((travelled / denom) * 100);
}

export function monitorPositions(args: {
  accountId: string;
  currency: string;
  equity: number;
  current: MonitoredPosition[];
  previous: MonitoredPosition[];
  thresholds: MonitoringRuleThresholds;
  /** Phase 6 freshness of this sync — stale position data is reported (§12). */
  freshness: "LIVE" | "RECENT" | "STALE" | "UNKNOWN";
}): { detections: Detection[]; closedTickets: string[] } {
  const { accountId, currency, equity, current, previous, thresholds: t } = args;
  const detections: Detection[] = [];
  const prevByTicket = new Map(previous.map((p) => [p.ticket, p]));
  const currByTicket = new Map(current.map((p) => [p.ticket, p]));
  const closedTickets: string[] = [];
  const nowIso = current[0]?.syncedAt ?? new Date().toISOString();

  for (const p of current) {
    const prev = prevByTicket.get(p.ticket);

    if (!prev) {
      detections.push({
        ruleKey: "POSITION_CHANGE",
        severity: "INFO",
        category: "POSITION_CHANGE",
        title: `Position opened: ${p.symbol} ${p.direction} ${p.volumeLots} lots`,
        description: `Ticket ${p.ticket} — ${p.direction} ${p.volumeLots} lots of ${p.symbol} at ${p.entryPrice}${p.stopLoss != null ? `, SL ${p.stopLoss}` : ", NO stop-loss"}${p.takeProfit != null ? `, TP ${p.takeProfit}` : ""}.`,
        accountId,
        positionTicket: p.ticket,
        dataSource: "MT5_SYNC",
        eventAt: p.openTime,
        dedupeKey: `POSITION_OPENED:${accountId}:${p.ticket}`,
      });
    } else {
      if (p.volumeLots < prev.volumeLots) {
        detections.push({
          ruleKey: "POSITION_CHANGE",
          severity: "INFO",
          category: "POSITION_CHANGE",
          title: `Partial close: ${p.symbol} ${prev.volumeLots} → ${p.volumeLots} lots`,
          description: `Ticket ${p.ticket} volume reduced by ${r2(prev.volumeLots - p.volumeLots)} lots (remaining ${p.volumeLots}).`,
          accountId,
          positionTicket: p.ticket,
          dataSource: "MT5_SYNC",
          eventAt: p.syncedAt,
          dedupeKey: `PARTIAL_CLOSE:${accountId}:${p.ticket}:${p.volumeLots}`,
        });
      } else if (p.volumeLots > prev.volumeLots) {
        detections.push({
          ruleKey: "POSITION_CHANGE",
          severity: "INFO",
          category: "POSITION_CHANGE",
          title: `Volume increased: ${p.symbol} ${prev.volumeLots} → ${p.volumeLots} lots`,
          description: `Ticket ${p.ticket} volume increased — this ADDS exposure rather than closing it.`,
          accountId,
          positionTicket: p.ticket,
          dataSource: "MT5_SYNC",
          eventAt: p.syncedAt,
          dedupeKey: `VOLUME_CHANGED:${accountId}:${p.ticket}:${p.volumeLots}`,
        });
      }
      if (!sameProtection(prev.stopLoss, p.stopLoss)) {
        detections.push({
          ruleKey: "POSITION_CHANGE",
          severity: "INFO",
          category: "POSITION_CHANGE",
          title: `Stop-loss changed: ${p.symbol} ${p.ticket}`,
          description:
            p.stopLoss == null
              ? `Ticket ${p.ticket} — stop-loss REMOVED (was ${prev.stopLoss}). The position now has no known protection.`
              : `Ticket ${p.ticket} — SL ${prev.stopLoss ?? "none"} → ${p.stopLoss}.`,
          accountId,
          positionTicket: p.ticket,
          dataSource: "MT5_SYNC",
          eventAt: p.syncedAt,
          dedupeKey: `SL_CHANGED:${accountId}:${p.ticket}:${p.stopLoss ?? "none"}`,
        });
      }
      if (!sameProtection(prev.takeProfit, p.takeProfit)) {
        detections.push({
          ruleKey: "POSITION_CHANGE",
          severity: "INFO",
          category: "POSITION_CHANGE",
          title: `Take-profit changed: ${p.symbol} ${p.ticket}`,
          description: `Ticket ${p.ticket} — TP ${prev.takeProfit ?? "none"} → ${p.takeProfit ?? "none"}.`,
          accountId,
          positionTicket: p.ticket,
          dataSource: "MT5_SYNC",
          eventAt: p.syncedAt,
          dedupeKey: `TP_CHANGED:${accountId}:${p.ticket}:${p.takeProfit ?? "none"}`,
        });
      }
    }

    // Missing stop-loss — explicitly NOT zero risk (§4B).
    if (p.stopLoss == null) {
      detections.push({
        ruleKey: "MISSING_SL",
        severity: "MEDIUM",
        category: "POSITION_RISK",
        title: `No stop-loss on ${p.symbol} ${p.direction} ${p.ticket}`,
        description: `Ticket ${p.ticket} (${p.volumeLots} lots ${p.symbol}) has no stop-loss. The risk is NOT assumed to be zero — without a stop the downside is bounded only by margin and gap risk.`,
        accountId,
        positionTicket: p.ticket,
        dataSource: "MT5_SYNC",
        eventAt: p.syncedAt,
        dedupeKey: `MISSING_SL:${accountId}:${p.ticket}`,
      });
    }

    // Price approaching the stop (§4B/§5).
    const prox = stopProximityPercent(p);
    if (prox != null && prox >= t.STOP_PROXIMITY.proximityPercent) {
      detections.push({
        ruleKey: "STOP_PROXIMITY",
        severity: "HIGH",
        category: "POSITION_RISK",
        title: `Price near stop-loss: ${p.symbol} ${p.ticket}`,
        description: `${prox}% of the entry→SL distance is consumed on ticket ${p.ticket} (current ${p.currentPrice}, SL ${p.stopLoss}; threshold ${t.STOP_PROXIMITY.proximityPercent}%).`,
        accountId,
        positionTicket: p.ticket,
        observedValue: { value: `${prox}%`, label: "stop distance consumed" },
        thresholdValue: {
          value: `${t.STOP_PROXIMITY.proximityPercent}%`,
          label: "configured proximity",
        },
        dataSource: "MT5_SYNC",
        eventAt: p.syncedAt,
        dedupeKey: `STOP_PROXIMITY:${accountId}:${p.ticket}`,
      });
    }

    // Floating loss threshold (per position, as % of account equity).
    if (p.profit < 0 && equity > 0) {
      const lossPct = r2((-p.profit / equity) * 100);
      const critical =
        t.FLOATING_LOSS.criticalPercent != null && lossPct >= t.FLOATING_LOSS.criticalPercent;
      if (lossPct >= t.FLOATING_LOSS.limitPercent) {
        detections.push({
          ruleKey: "FLOATING_LOSS",
          severity: critical ? "CRITICAL" : "MEDIUM",
          category: "POSITION_RISK",
          title: `Floating loss ${(-p.profit).toFixed(2)} ${currency} (${lossPct}% of equity) on ${p.symbol}`,
          description: `Ticket ${p.ticket} is ${(-p.profit).toFixed(2)} ${currency} underwater (${lossPct}% of account equity${critical ? ` — past the critical level ${t.FLOATING_LOSS.criticalPercent}%` : ""}; limit ${t.FLOATING_LOSS.limitPercent}%).`,
          accountId,
          positionTicket: p.ticket,
          observedValue: { value: `${(-p.profit).toFixed(2)} ${currency}`, label: "floating loss" },
          thresholdValue: { value: `${t.FLOATING_LOSS.limitPercent}%`, label: "configured limit" },
          dataSource: "MT5_SYNC",
          eventAt: p.syncedAt,
          dedupeKey: `FLOATING_LOSS:${accountId}:${p.ticket}`,
        });
      }
    }

    // Approaching the target — informational.
    const tp = targetProximityPercent(p);
    if (tp != null && tp >= 90) {
      detections.push({
        ruleKey: "POSITION_CHANGE",
        severity: "INFO",
        category: "POSITION_CHANGE",
        title: `Near take-profit: ${p.symbol} ${p.ticket}`,
        description: `${tp}% of the entry→TP distance travelled (current ${p.currentPrice}, TP ${p.takeProfit}).`,
        accountId,
        positionTicket: p.ticket,
        dataSource: "MT5_SYNC",
        eventAt: p.syncedAt,
        dedupeKey: `TP_NEAR:${accountId}:${p.ticket}:${p.takeProfit}`,
      });
    }
  }

  for (const prev of previous) {
    if (!currByTicket.has(prev.ticket)) {
      closedTickets.push(prev.ticket);
      detections.push({
        ruleKey: "POSITION_CHANGE",
        severity: "INFO",
        category: "POSITION_CHANGE",
        title: `Position closed: ${prev.symbol} ${prev.direction} ${prev.ticket}`,
        description: `Ticket ${prev.ticket} (${prev.volumeLots} lots ${prev.symbol}) is no longer open. Its last floating P&L was ${prev.profit.toFixed(2)} ${currency}.`,
        accountId,
        positionTicket: prev.ticket,
        dataSource: "MT5_SYNC",
        eventAt: nowIso,
        dedupeKey: `POSITION_CLOSED:${accountId}:${prev.ticket}`,
      });
    }
  }

  // Stale position data (§12) — reported once per stale cycle.
  if (args.freshness === "STALE" || args.freshness === "UNKNOWN") {
    if (current.length > 0 || previous.length > 0) {
      detections.push({
        ruleKey: "CONNECTION_STALE",
        severity: "LOW",
        category: "DATA_QUALITY",
        title: "Position data is stale",
        description:
          "Position rows have not been refreshed within the freshness policy; proximity and P&L readings may be outdated.",
        accountId,
        dataSource: "MT5_SYNC",
        eventAt: nowIso,
        dedupeKey: `CONNECTION_STALE:${accountId}`,
      });
    }
  }

  return { detections, closedTickets };
}
