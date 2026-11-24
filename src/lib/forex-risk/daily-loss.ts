/**
 * Phase 4 — Daily loss limit engine (spec §7).
 *
 * Timezone-aware day boundaries: the trading day is defined in the ACCOUNT's
 * configured timezone via `Intl` — never the server's or the device's local
 * clock. Day/week/month resets therefore do NOT move when the user changes
 * the device clock; they depend only on the evaluation instant (injected) +
 * the configured IANA timezone.
 *
 * Loss methodology is EXPLICIT (the profile's `lossBasis`):
 *   REALIZED_ONLY            → today's realized P&L only
 *   REALIZED_PLUS_UNREALIZED → realized + current unrealized + accrued costs
 *
 * Account flows (deposits/withdrawals/transfers/adjustments) are NOT P&L:
 * they adjust the BASELINE (§7 documented rule):
 *   adjustedBaseline = dayStartValue + deposits − withdrawals − adjustmentsOut
 * so funding an account never looks like profit and withdrawing never looks
 * like a loss.
 */
export type LossBasisForCalc = "REALIZED_ONLY" | "REALIZED_PLUS_UNREALIZED";

// ─── Timezone-aware boundaries (pure, deterministic) ─────────────────────────

/** IANA-offset of `timeZone` at instant `date`, in ms (positive east of UTC). */
export function tzOffsetMs(date: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(date).reduce<Record<string, string>>((acc, p) => {
    if (p.type !== "literal") acc[p.type] = p.value;
    return acc;
  }, {});
  // hour "24" edge (hourCycle) → treat as 0 of the next day.
  const hour = parts.hour === "24" ? 0 : Number(parts.hour);
  const asUTC = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second),
  );
  return asUTC - date.getTime();
}

/** UTC instant of LOCAL midnight (the day boundary) for `timeZone`. */
export function startOfDayUtc(now: Date, timeZone: string): Date {
  const off = tzOffsetMs(now, timeZone);
  const localMs = now.getTime() + off;
  const localMidnight = Math.floor(localMs / 86_400_000) * 86_400_000;
  return new Date(localMidnight - off);
}

/** UTC instant of the start of the LOCAL ISO week (Monday 00:00). */
export function startOfWeekUtc(now: Date, timeZone: string): Date {
  const day = startOfDayUtc(now, timeZone);
  const off = tzOffsetMs(day, timeZone);
  const localMs = day.getTime() + off;
  // JS getUTCDay on the shifted instant: 0=Sun..6=Sat → Monday-start.
  const dow = (new Date(localMs).getUTCDay() + 6) % 7;
  return new Date(day.getTime() - dow * 86_400_000);
}

/** UTC instant of the start of the LOCAL month. */
export function startOfMonthUtc(now: Date, timeZone: string): Date {
  const off = tzOffsetMs(now, timeZone);
  const localMs = now.getTime() + off;
  const d = new Date(localMs);
  const firstLocalMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  return new Date(firstLocalMs - off);
}

/** Stable day key (YYYY-MM-DD) in the account timezone — for grouping. */
export function tradingDayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

// ─── Daily loss engine ───────────────────────────────────────────────────────

export interface DailyLossInput {
  /** Value at the day boundary (balance or equity per the profile basis). */
  dayStartValue: number;
  /** Realized P&L so far today (account currency, net of booked fees). */
  realizedPnl: number;
  /** Current unrealized P&L of open positions (account currency). */
  unrealizedPnl: number;
  /** Accrued-but-unbooked costs today (commissions + swap + fees, ≥ 0). */
  accruedCosts: number;
  /** Account flows since the day boundary (§7 baseline rule). */
  deposits: number;
  withdrawals: number;
  /** Evaluation instant + timezone for the boundary (injected, deterministic). */
  now: Date;
  timeZone: string;
  /** Selected methodology (profile.lossBasis). */
  basis: LossBasisForCalc;
  limits: {
    maxDailyLossPercent: number | null;
    maxDailyLossAmount: number | null;
    dailyProfitLockPercent: number | null;
  };
}

export interface DailyLossEvaluation {
  /** Adjusted baseline after flows. */
  adjustedBaseline: number;
  /** Day P&L under the selected basis (signed; negative = losing day). */
  dayPnl: number;
  /** max(0, −dayPnl) — the loss amount. */
  dayLoss: number;
  /** Loss as % of the adjusted baseline (baseline > 0). */
  dayLossPercent: number | null;
  /** Remaining loss budget (min of the binding caps), null when no limits. */
  dailyLossRemaining: number | null;
  dayKey: string;
  evaluations: {
    code: "DAILY_LOSS_LIMIT" | "DAILY_LOSS_AMOUNT_LIMIT" | "DAILY_PROFIT_TARGET_REACHED";
    fired: boolean;
    message?: string;
    details?: Record<string, string>;
  }[];
  assumptions: string[];
}

export function evaluateDailyLoss(input: DailyLossInput): DailyLossEvaluation {
  const assumptions: string[] = [];
  const adjustedBaseline = input.dayStartValue + input.deposits - input.withdrawals;
  if (input.deposits !== 0 || input.withdrawals !== 0) {
    assumptions.push(
      `Baseline adjusted for today's flows: +${input.deposits.toFixed(2)} deposits, −${input.withdrawals.toFixed(2)} withdrawals — flows are not P&L (§7).`,
    );
  }

  const dayPnl =
    input.basis === "REALIZED_ONLY"
      ? input.realizedPnl
      : input.realizedPnl + input.unrealizedPnl - input.accruedCosts;
  if (input.basis === "REALIZED_PLUS_UNREALIZED") {
    assumptions.push(
      "Loss basis REALIZED_PLUS_UNREALIZED: floating P&L and accrued costs count toward the daily limit.",
    );
  } else {
    assumptions.push(
      "Loss basis REALIZED_ONLY: floating P&L is excluded from the daily limit (risk remains in the open-risk engine).",
    );
  }

  const dayLoss = Math.max(0, -dayPnl);
  const dayLossPercent = adjustedBaseline > 0 ? (dayLoss / adjustedBaseline) * 100 : null;
  if (adjustedBaseline <= 0) {
    assumptions.push(
      "Adjusted baseline ≤ 0 — percentage limits are not computable; flat-amount limits still apply.",
    );
  }

  const evaluations: DailyLossEvaluation["evaluations"] = [];

  // Percentage cap (of adjusted baseline).
  let pctCapBudget: number | null = null;
  if (input.limits.maxDailyLossPercent !== null && adjustedBaseline > 0) {
    const cap = (adjustedBaseline * input.limits.maxDailyLossPercent) / 100;
    pctCapBudget = Math.max(0, cap - dayLoss);
    if (dayLoss >= cap) {
      evaluations.push({
        code: "DAILY_LOSS_LIMIT",
        fired: true,
        message: `Daily loss limit reached: ${dayLoss.toFixed(2)} lost vs the ${input.limits.maxDailyLossPercent}% cap (${cap.toFixed(2)}) of the adjusted baseline.`,
        details: {
          dayLoss: dayLoss.toFixed(2),
          cap: cap.toFixed(2),
          capPercent: String(input.limits.maxDailyLossPercent),
          adjustedBaseline: adjustedBaseline.toFixed(2),
          dayPnl: dayPnl.toFixed(2),
        },
      });
    }
  }

  // Flat amount cap.
  let amountCapBudget: number | null = null;
  if (input.limits.maxDailyLossAmount !== null) {
    amountCapBudget = Math.max(0, input.limits.maxDailyLossAmount - dayLoss);
    if (dayLoss >= input.limits.maxDailyLossAmount) {
      evaluations.push({
        code: "DAILY_LOSS_AMOUNT_LIMIT",
        fired: true,
        message: `Daily loss amount limit reached: ${dayLoss.toFixed(2)} lost vs the ${input.limits.maxDailyLossAmount.toFixed(2)} cap.`,
        details: {
          dayLoss: dayLoss.toFixed(2),
          cap: input.limits.maxDailyLossAmount.toFixed(2),
          dayPnl: dayPnl.toFixed(2),
        },
      });
    }
  }

  // Daily profit lock.
  if (input.limits.dailyProfitLockPercent !== null && adjustedBaseline > 0) {
    const target = (adjustedBaseline * input.limits.dailyProfitLockPercent) / 100;
    if (dayPnl >= target) {
      evaluations.push({
        code: "DAILY_PROFIT_TARGET_REACHED",
        fired: true,
        message: `Daily profit lock reached: +${dayPnl.toFixed(2)} ≥ the ${input.limits.dailyProfitLockPercent}% lock (${target.toFixed(2)}).`,
        details: { dayPnl: dayPnl.toFixed(2), lockTarget: target.toFixed(2) },
      });
    }
  }

  const budgets = [pctCapBudget, amountCapBudget].filter((v): v is number => v !== null);
  const dailyLossRemaining = budgets.length > 0 ? Math.min(...budgets) : null;

  return {
    adjustedBaseline,
    dayPnl,
    dayLoss,
    dayLossPercent,
    dailyLossRemaining,
    dayKey: tradingDayKey(input.now, input.timeZone),
    evaluations,
    assumptions,
  };
}
