import { db } from "@/lib/db";
import { evaluateForexTradeRisk } from "@/server/lib/risk/forex-engine";
import type { ScannerRiskResult } from "@/lib/scanner/types";

export async function findScannerForexAccount(userId: string) {
  return db.tradingAccount.findFirst({
    where: { userId, market: "FOREX", isArchived: false },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, currency: true },
  });
}

export async function evaluateScannerRisk(args: {
  userId: string;
  symbol: string;
  direction: "LONG" | "SHORT" | "NEUTRAL";
  entryPrice: number | null;
  stopLoss: number | null;
  volumeLots: string | null;
  now: Date;
}): Promise<ScannerRiskResult> {
  const assumptions: string[] = [];
  if (args.direction === "NEUTRAL") {
    return {
      outcome: "INSUFFICIENT_DATA",
      reasonCodes: ["DIRECTION_NEUTRAL"],
      warnings: [],
      violatedRules: [],
      accountId: null,
      assumptions: ["No directional trade proposal was available for risk evaluation."],
    };
  }

  const account = await findScannerForexAccount(args.userId);
  if (!account) {
    return {
      outcome: "INSUFFICIENT_DATA",
      reasonCodes: ["NO_FOREX_ACCOUNT"],
      warnings: [],
      violatedRules: [],
      accountId: null,
      assumptions: [
        "No owned non-archived FOREX TradingAccount is available; scanner cannot claim risk ALLOW.",
      ],
    };
  }

  if (args.entryPrice == null || !Number.isFinite(args.entryPrice)) {
    return {
      outcome: "INSUFFICIENT_DATA",
      reasonCodes: ["MISSING_ENTRY_PRICE"],
      warnings: [],
      violatedRules: [],
      accountId: account.id,
      assumptions: ["Entry price is unavailable; risk evaluation was not fabricated."],
    };
  }

  let volumeLots = args.volumeLots;
  if (!volumeLots) {
    volumeLots = "0.01";
    assumptions.push(
      "Illustrative risk check used volumeLots=0.01 because no plan volume was available.",
    );
  }

  const result = await evaluateForexTradeRisk(
    args.userId,
    account.id,
    {
      symbol: args.symbol,
      direction: args.direction,
      entryPrice: args.entryPrice,
      stopLossPrice: args.stopLoss,
      volumeLots,
    },
    { now: args.now },
  );

  if (!result.ok) {
    return {
      outcome: "INSUFFICIENT_DATA",
      reasonCodes: [result.code],
      warnings: [],
      violatedRules: [{ code: result.code, message: result.message, action: "BLOCK" }],
      accountId: account.id,
      assumptions,
    };
  }

  const d = result.decision;
  return {
    outcome: d.outcome,
    reasonCodes: [...(d.reasonCodes ?? [])],
    warnings: (d.warnings ?? []).map((w: any) => ({
      code: String(w.code ?? "WARNING"),
      message: String(w.message ?? ""),
    })),
    violatedRules: (d.violatedRules ?? []).map((r: any) => ({
      code: String(r.code ?? "RULE"),
      message: String(r.message ?? ""),
      action: r.action === "WARN" ? "WARN" : "BLOCK",
    })),
    accountId: account.id,
    assumptions,
  };
}
