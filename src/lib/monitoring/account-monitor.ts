/**
 * Phase 10 — Account monitor (spec §4A).
 *
 * Pure + deterministic. Detects daily-loss, drawdown, margin, free-margin and
 * rapid-decline breaches from MT5-supplied account state. Open-risk comes from
 * the PHASE 4 engine (risk-from-mt5.ts) — this monitor never re-computes it.
 */
import type { AccountMonitorInput, Detection } from "./types";
import type { MonitoringRuleThresholds } from "./rules";

const r2 = (n: number) => Math.round(n * 100) / 100;

export function pct(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return r2((part / whole) * 100);
}

export function monitorAccount(
  input: AccountMonitorInput,
  t: MonitoringRuleThresholds,
): Detection[] {
  const detections: Detection[] = [];
  const acct = input.accountId;
  const nowIso = input.dataCapturedAt;

  // ── Daily loss vs the day's baseline equity (§4A) ──
  if (
    input.dailyBaselineEquity != null &&
    input.dailyBaselineEquity > 0 &&
    input.equity < input.dailyBaselineEquity
  ) {
    const lossPct = pct(input.dailyBaselineEquity - input.equity, input.dailyBaselineEquity) ?? 0;
    if (t.DAILY_LOSS.criticalPercent != null && lossPct >= t.DAILY_LOSS.criticalPercent) {
      detections.push({
        ruleKey: "DAILY_LOSS",
        severity: "CRITICAL",
        category: "DAILY_LOSS",
        title: `Daily loss ${lossPct}% — critical threshold crossed`,
        description: `Equity ${input.equity.toFixed(2)} ${input.currency} is ${lossPct}% below today's baseline ${input.dailyBaselineEquity.toFixed(2)}. The critical daily-loss threshold (${t.DAILY_LOSS.criticalPercent}%) is breached.`,
        accountId: acct,
        observedValue: { value: `${lossPct}%`, label: "daily loss" },
        thresholdValue: { value: `${t.DAILY_LOSS.limitPercent}%`, label: "configured limit" },
        dataSource: "MT5_SYNC",
        eventAt: nowIso,
        dedupeKey: `DAILY_LOSS:${acct}:${input.dailyBaselineDate ?? "day"}`,
      });
    } else if (lossPct >= t.DAILY_LOSS.limitPercent) {
      detections.push({
        ruleKey: "DAILY_LOSS",
        severity: "MEDIUM",
        category: "DAILY_LOSS",
        title: `Daily loss ${lossPct}% reached`,
        description: `Equity is ${lossPct}% below today's baseline (${input.dailyBaselineEquity.toFixed(2)} → ${input.equity.toFixed(2)} ${input.currency}). Your configured daily-loss limit is ${t.DAILY_LOSS.limitPercent}%.`,
        accountId: acct,
        observedValue: { value: `${lossPct}%`, label: "daily loss" },
        thresholdValue: { value: `${t.DAILY_LOSS.limitPercent}%`, label: "configured limit" },
        dataSource: "MT5_SYNC",
        eventAt: nowIso,
        dedupeKey: `DAILY_LOSS:${acct}:${input.dailyBaselineDate ?? "day"}`,
      });
    }
  }

  // ── Drawdown from the running peak equity (§4A) ──
  if (input.peakEquity > 0 && input.equity < input.peakEquity) {
    const ddPct = pct(input.peakEquity - input.equity, input.peakEquity) ?? 0;
    if (ddPct >= t.DRAWDOWN.limitPercent) {
      const critical = t.DRAWDOWN.criticalPercent != null && ddPct >= t.DRAWDOWN.criticalPercent;
      detections.push({
        ruleKey: "DRAWDOWN",
        severity: critical ? "CRITICAL" : "MEDIUM",
        category: "DRAWDOWN",
        title: `Drawdown ${ddPct}% from equity peak`,
        description: `Equity ${input.equity.toFixed(2)} is ${ddPct}% below the recorded peak ${input.peakEquity.toFixed(2)} ${input.currency}${critical ? ` — past the critical level (${t.DRAWDOWN.criticalPercent}%)` : ""}.`,
        accountId: acct,
        observedValue: { value: `${ddPct}%`, label: "drawdown" },
        thresholdValue: { value: `${t.DRAWDOWN.limitPercent}%`, label: "configured limit" },
        dataSource: "MT5_SYNC",
        eventAt: nowIso,
        dedupeKey: `DRAWDOWN:${acct}`,
      });
    }
  }

  // ── Margin level (equity/margin × 100) — fires when BELOW the limit ──
  if (input.marginLevelPercent != null) {
    const critical =
      t.MARGIN_LEVEL.criticalPercent != null &&
      input.marginLevelPercent <= t.MARGIN_LEVEL.criticalPercent;
    if (input.marginLevelPercent <= t.MARGIN_LEVEL.limitPercent) {
      detections.push({
        ruleKey: "MARGIN_LEVEL",
        severity: critical ? "CRITICAL" : "MEDIUM",
        category: "MARGIN_RISK",
        title: `Margin level ${input.marginLevelPercent}% is low`,
        description: `Margin level (equity ÷ used margin) is ${input.marginLevelPercent}%, at or below your configured ${t.MARGIN_LEVEL.limitPercent}%${critical ? ` (critical ${t.MARGIN_LEVEL.criticalPercent}%)` : ""}. Stop-outs become possible when this approaches 100%.`,
        accountId: acct,
        observedValue: { value: `${input.marginLevelPercent}%`, label: "margin level" },
        thresholdValue: { value: `${t.MARGIN_LEVEL.limitPercent}%`, label: "configured floor" },
        dataSource: "MT5_SYNC",
        eventAt: nowIso,
        dedupeKey: `MARGIN_LEVEL:${acct}`,
      });
    }
  }

  // ── Free margin as a share of equity ──
  const freePct = pct(input.freeMargin, input.equity);
  if (freePct != null && freePct <= t.FREE_MARGIN.limitPercent && input.marginUsed > 0) {
    const critical =
      t.FREE_MARGIN.criticalPercent != null && freePct <= t.FREE_MARGIN.criticalPercent;
    detections.push({
      ruleKey: "FREE_MARGIN",
      severity: critical ? "CRITICAL" : "LOW",
      category: "MARGIN_RISK",
      title: `Free margin down to ${freePct}% of equity`,
      description: `Free margin ${input.freeMargin.toFixed(2)} is ${freePct}% of equity (${input.equity.toFixed(2)} ${input.currency}); configured floor ${t.FREE_MARGIN.limitPercent}%. New exposure leaves little buffer.`,
      accountId: acct,
      observedValue: { value: `${freePct}%`, label: "free margin" },
      thresholdValue: { value: `${t.FREE_MARGIN.limitPercent}%`, label: "configured floor" },
      dataSource: "MT5_SYNC",
      eventAt: nowIso,
      dedupeKey: `FREE_MARGIN:${acct}`,
    });
  }

  // ── Rapid equity decline vs the previous snapshot (§4A) ──
  if (input.previous && input.previous.equity > 0) {
    const windowMs = t.EQUITY_DECLINE.windowMinutes * 60_000;
    const ageMs =
      new Date(input.dataCapturedAt).getTime() - new Date(input.previous.capturedAt).getTime();
    if (ageMs > 0 && ageMs <= windowMs) {
      const dropPct = pct(input.previous.equity - input.equity, input.previous.equity) ?? 0;
      if (dropPct >= t.EQUITY_DECLINE.limitPercent) {
        detections.push({
          ruleKey: "EQUITY_DECLINE",
          severity: "HIGH",
          category: "ACCOUNT_RISK",
          title: `Equity fell ${dropPct}% within ${Math.round(ageMs / 60_000)} minutes`,
          description: `Equity dropped from ${input.previous.equity.toFixed(2)} to ${input.equity.toFixed(2)} ${input.currency} in ${Math.round(ageMs / 60_000)} min (threshold ${t.EQUITY_DECLINE.limitPercent}% in ${t.EQUITY_DECLINE.windowMinutes} min).`,
          accountId: acct,
          observedValue: { value: `${dropPct}%`, label: "rapid decline" },
          thresholdValue: { value: `${t.EQUITY_DECLINE.limitPercent}%`, label: "in-window limit" },
          dataSource: "MT5_SYNC",
          eventAt: nowIso,
          dedupeKey: `EQUITY_DECLINE:${acct}:${new Date(input.dataCapturedAt).toISOString().slice(0, 13)}`,
        });
      }
    }
  }

  // ── Aggregate open risk (value from the Phase 4 engine — never recomputed) ──
  if (
    input.openRiskPercent != null &&
    t.OPEN_RISK.criticalPercent != null &&
    input.openRiskPercent >= t.OPEN_RISK.criticalPercent
  ) {
    detections.push({
      ruleKey: "OPEN_RISK",
      severity: "CRITICAL",
      category: "ACCOUNT_RISK",
      title: `Open risk ${input.openRiskPercent}% of equity — critical`,
      description: `The Phase 4 open-risk evaluation reports ${input.openRiskPercent}% of equity at risk across open positions, past the critical level (${t.OPEN_RISK.criticalPercent}%).`,
      accountId: acct,
      observedValue: { value: `${input.openRiskPercent}%`, label: "open risk" },
      thresholdValue: { value: `${t.OPEN_RISK.limitPercent}%`, label: "configured limit" },
      dataSource: "MT5_SYNC",
      eventAt: nowIso,
      dedupeKey: `OPEN_RISK:${acct}`,
    });
  } else if (input.openRiskPercent != null && input.openRiskPercent >= t.OPEN_RISK.limitPercent) {
    detections.push({
      ruleKey: "OPEN_RISK",
      severity: "MEDIUM",
      category: "ACCOUNT_RISK",
      title: `Open risk ${input.openRiskPercent}% of equity`,
      description: `The Phase 4 open-risk evaluation reports ${input.openRiskPercent}% of equity at risk (configured limit ${t.OPEN_RISK.limitPercent}%).`,
      accountId: acct,
      observedValue: { value: `${input.openRiskPercent}%`, label: "open risk" },
      thresholdValue: { value: `${t.OPEN_RISK.limitPercent}%`, label: "configured limit" },
      dataSource: "MT5_SYNC",
      eventAt: nowIso,
      dedupeKey: `OPEN_RISK:${acct}`,
    });
  }

  // ── Data quality: monitoring is running on stale MT5 data (§12) ──
  if (input.freshness === "STALE" || input.freshness === "UNKNOWN") {
    detections.push({
      ruleKey: "CONNECTION_STALE",
      severity: "LOW",
      category: "DATA_QUALITY",
      title: `Monitoring data is ${input.freshness === "UNKNOWN" ? "missing" : "stale"}`,
      description: `The latest MT5 sync predates the staleness policy. This snapshot is explicitly NOT live; risk readings reflect the last synchronized state.`,
      accountId: acct,
      dataSource: "MT5_SYNC",
      eventAt: nowIso,
      dedupeKey: `CONNECTION_STALE:${acct}`,
    });
  }

  return detections;
}
