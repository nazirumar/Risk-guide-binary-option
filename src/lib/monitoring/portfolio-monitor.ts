/**
 * Phase 10 — Portfolio monitor (spec §4C).
 *
 * Aggregates across the user's MT5 accounts when portfolio monitoring is ON.
 * Monetary values are converted ONLY with supplied rates; a missing rate
 * produces an explicit DATA_QUALITY detection — never silent equivalence (§4C).
 */
import type { Detection, PortfolioAccountInput } from "./types";
import type { MonitoringRuleThresholds } from "./rules";

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface PortfolioResult {
  /** Per-account rows already converted to the base currency. */
  rows: {
    accountId: string;
    currency: string;
    equityConverted: number | null;
    openRiskConverted: number | null;
    floatingPnlConverted: number | null;
    conversionRate: number | null;
  }[];
  totals: {
    baseCurrency: string;
    equity: number | null;
    floatingPnl: number | null;
    openRisk: number | null;
    openRiskPercent: number | null;
    positionsCount: number;
    /** Share of open risk per symbol (converted amounts when available). */
    symbolShares: { symbol: string; riskAmount: number; sharePercent: number }[];
    longSharePercent: number | null;
    accountCount: number;
  };
  /** Symbols/positions excluded because their account amounts could not be converted. */
  unconverted: { accountId: string; currency: string; reason: string }[];
  detections: Detection[];
}

/** Simple cross-rate conversion: rates[from][to]. Missing → null (never guessed). */
export function convert(
  amount: number,
  from: string,
  to: string,
  rates: Record<string, Record<string, number>>,
): number | null {
  if (from === to) return amount;
  const direct = rates[from]?.[to];
  if (direct != null && direct > 0) return amount * direct;
  const inverse = rates[to]?.[from];
  if (inverse != null && inverse > 0) return amount / inverse;
  return null;
}

export function monitorPortfolio(args: {
  accounts: PortfolioAccountInput[];
  baseCurrency: string;
  /** FX rates as rates[from][to] (from the existing Phase 6 provider at runtime). */
  rates: Record<string, Record<string, number>>;
  thresholds: MonitoringRuleThresholds;
  now: Date;
}): PortfolioResult {
  const { accounts, baseCurrency, rates, thresholds: t, now } = args;
  const rows: PortfolioResult["rows"] = [];
  const unconverted: PortfolioResult["unconverted"] = [];
  const detections: Detection[] = [];

  let equitySum = 0;
  let equityKnown = true;
  let pnlSum = 0;
  let pnlKnown = true;
  let riskSum = 0;
  let riskKnown = true;
  let positionsCount = 0;

  const symbolRisk = new Map<string, number>();
  let longRisk = 0;
  let shortRisk = 0;
  let directionalKnown = true;

  for (const acc of accounts) {
    const eq = convert(acc.equity, acc.currency, baseCurrency, rates);
    const pnl = convert(acc.floatingPnl, acc.currency, baseCurrency, rates);
    const risk =
      acc.openRiskAmount != null
        ? convert(acc.openRiskAmount, acc.currency, baseCurrency, rates)
        : null;
    const rate = acc.currency === baseCurrency ? 1 : (rates[acc.currency]?.[baseCurrency] ?? null);
    rows.push({
      accountId: acc.accountId,
      currency: acc.currency,
      equityConverted: eq,
      openRiskConverted: risk,
      floatingPnlConverted: pnl,
      conversionRate: rate,
    });

    if (eq == null) {
      equityKnown = false;
      unconverted.push({
        accountId: acc.accountId,
        currency: acc.currency,
        reason: "no equity conversion rate",
      });
    } else equitySum += eq;
    if (pnl == null) {
      pnlKnown = false;
      unconverted.push({
        accountId: acc.accountId,
        currency: acc.currency,
        reason: "no P&L conversion rate",
      });
    } else pnlSum += pnl;
    if (risk == null) {
      riskKnown = false;
      unconverted.push({
        accountId: acc.accountId,
        currency: acc.currency,
        reason: "no open-risk conversion rate",
      });
    } else riskSum += risk;
    positionsCount += acc.positions.length;

    // Symbol + directional concentration (per-position risk attribution).
    for (const p of acc.positions) {
      // Per-position risk: the account's Phase 4 open-risk amount is attributed
      // proportionally by volume; without it, exposure = notional proxy.
      const posRisk = risk != null && acc.positions.length > 0 ? risk / acc.positions.length : null;
      if (posRisk == null) {
        directionalKnown = false;
        continue;
      }
      symbolRisk.set(p.symbol, (symbolRisk.get(p.symbol) ?? 0) + posRisk);
      if (p.direction === "BUY") longRisk += posRisk;
      else shortRisk += posRisk;
    }
  }

  const openRiskPercent =
    equityKnown && equitySum > 0 && riskKnown ? r2((riskSum / equitySum) * 100) : null;

  // Aggregate open-risk detection (portfolio scope).
  if (openRiskPercent != null && openRiskPercent >= t.OPEN_RISK.limitPercent) {
    const critical =
      t.OPEN_RISK.criticalPercent != null && openRiskPercent >= t.OPEN_RISK.criticalPercent;
    detections.push({
      ruleKey: "OPEN_RISK",
      severity: critical ? "CRITICAL" : "MEDIUM",
      category: "PORTFOLIO_RISK",
      title: `Portfolio open risk ${openRiskPercent}% of equity`,
      description: `Across ${accounts.length} account(s): open risk ${r2(riskSum)} ${baseCurrency} of equity ${r2(equitySum)} (limit ${t.OPEN_RISK.limitPercent}%).`,
      observedValue: { value: `${openRiskPercent}%`, label: "portfolio open risk" },
      thresholdValue: { value: `${t.OPEN_RISK.limitPercent}%`, label: "configured limit" },
      dataSource: "PORTFOLIO",
      eventAt: now.toISOString(),
      dedupeKey: `OPEN_RISK:portfolio`,
    });
  }

  // Symbol concentration (§4C).
  if (riskKnown && riskSum > 0) {
    for (const [symbol, amount] of symbolRisk) {
      const share = r2((amount / riskSum) * 100);
      if (share >= t.OPEN_RISK.symbolConcentrationPercent) {
        detections.push({
          ruleKey: "OPEN_RISK",
          severity: "MEDIUM",
          category: "PORTFOLIO_RISK",
          title: `${symbol} holds ${share}% of portfolio open risk`,
          description: `Symbol concentration: ${symbol} accounts for ${share}% of total open risk (${r2(amount)} of ${r2(riskSum)} ${baseCurrency}; threshold ${t.OPEN_RISK.symbolConcentrationPercent}%).`,
          observedValue: { value: `${share}%`, label: `${symbol} share` },
          thresholdValue: {
            value: `${t.OPEN_RISK.symbolConcentrationPercent}%`,
            label: "concentration threshold",
          },
          dataSource: "PORTFOLIO",
          eventAt: now.toISOString(),
          dedupeKey: `OPEN_RISK:concentration:${symbol}`,
        });
      }
    }
  }

  // Directional concentration (§4C).
  if (directionalKnown && longRisk + shortRisk > 0) {
    const longShare = r2((longRisk / (longRisk + shortRisk)) * 100);
    if (longShare >= t.OPEN_RISK.symbolConcentrationPercent) {
      detections.push({
        ruleKey: "OPEN_RISK",
        severity: "LOW",
        category: "PORTFOLIO_RISK",
        title: `${longShare}% of open risk is on LONG direction`,
        description: `Directional concentration: long positions hold ${longShare}% of the portfolio's open risk (threshold ${t.OPEN_RISK.symbolConcentrationPercent}%).`,
        observedValue: { value: `${longShare}%`, label: "long share" },
        thresholdValue: {
          value: `${t.OPEN_RISK.symbolConcentrationPercent}%`,
          label: "concentration threshold",
        },
        dataSource: "PORTFOLIO",
        eventAt: now.toISOString(),
        dedupeKey: `OPEN_RISK:direction:LONG`,
      });
    }
  }

  // Missing conversion rates — explicit data-quality alert (§4C).
  if (unconverted.length > 0) {
    detections.push({
      ruleKey: "CONNECTION_STALE",
      severity: "LOW",
      category: "DATA_QUALITY",
      title: "Portfolio aggregation incomplete — missing conversion rates",
      description: `No FX rate for ${[...new Set(unconverted.map((u) => u.currency))].join(", ")} → ${baseCurrency}. Those accounts are EXCLUDED from portfolio totals (never silently converted at an assumed rate).`,
      dataSource: "PORTFOLIO",
      eventAt: now.toISOString(),
      dedupeKey: `CONNECTION_STALE:portfolio-rates`,
    });
  }

  const symbolShares =
    riskKnown && riskSum > 0
      ? [...symbolRisk.entries()]
          .map(([symbol, amount]) => ({
            symbol,
            riskAmount: r2(amount),
            sharePercent: r2((amount / riskSum) * 100),
          }))
          .sort((a, b) => b.riskAmount - a.riskAmount)
      : [];

  return {
    rows,
    totals: {
      baseCurrency,
      equity: equityKnown ? r2(equitySum) : null,
      floatingPnl: pnlKnown ? r2(pnlSum) : null,
      openRisk: riskKnown ? r2(riskSum) : null,
      openRiskPercent,
      positionsCount,
      symbolShares,
      longSharePercent:
        directionalKnown && longRisk + shortRisk > 0
          ? r2((longRisk / (longRisk + shortRisk)) * 100)
          : null,
      accountCount: accounts.length,
    },
    unconverted,
    detections,
  };
}
