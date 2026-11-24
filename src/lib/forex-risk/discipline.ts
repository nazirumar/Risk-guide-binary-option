/**
 * Phase 4 — Discipline controls (spec §12).
 *
 * Consecutive losses, trade frequency, cooldown and lockout — with
 * configurable ACTIONS per rule (warning / block / cooldown). Two hard
 * principles:
 *   - NEVER increase risk after losses (no martingale / loss-recovery);
 *     the only streak-related adjustment is a risk REDUCTION.
 *   - Trade QUALITY is tracked separately from OUTCOME: `followedPlan` and
 *     `qualityTags` travel with each closed trade, so a losing trade can
 *     still be a properly executed trade (and vice versa).
 */
import { resolveRuleAction, type ForexRiskProfileConfig } from "./risk-profile";
import type { RuleEvaluation } from "./decision";

export interface ClosedTradeInput {
  tradeId: string;
  /** Signed realized P&L (account currency). */
  profitLoss: number;
  closedAt: Date;
  /** Trade quality flag — separate from outcome (§12). */
  followedPlan?: boolean;
}

export interface DisciplineInput {
  /** Closed trades, OLDEST first (only the tail matters). */
  closedTrades: readonly ClosedTradeInput[];
  /** Count of trades opened TODAY (already timezone-bucketed by the caller). */
  tradesToday: number;
  /** Timestamp of the most recent rule violation (any rule), or null. */
  lastViolationAt: Date | null;
  /** Lockout expiry previously issued (from a CRITICAL BLOCK event), or null. */
  lockoutUntil: Date | null;
  now: Date;
  profile: ForexRiskProfileConfig;
}

export interface DisciplineResult {
  /** Trailing count of consecutive profitLoss < 0 trades. */
  consecutiveLosses: number;
  /** True when the streak meets maxConsecutiveLosses. */
  streakActive: boolean;
  evaluations: RuleEvaluation[];
  assumptions: string[];
  /** Suggested cooldown expiry for the UI (informational). */
  cooldownUntil: Date | null;
}

export function evaluateDiscipline(input: DisciplineInput): DisciplineResult {
  const { profile } = input;
  const evaluations: RuleEvaluation[] = [];
  const assumptions: string[] = [];

  // ── Consecutive losses (trailing streak; any non-loss breaks it) ───────────
  let consecutiveLosses = 0;
  for (let i = input.closedTrades.length - 1; i >= 0; i--) {
    if (input.closedTrades[i].profitLoss < 0) consecutiveLosses++;
    else break;
  }
  const streakActive =
    profile.maxConsecutiveLosses !== null && consecutiveLosses >= profile.maxConsecutiveLosses;

  if (profile.maxConsecutiveLosses !== null && streakActive) {
    const act = resolveRuleAction(profile, "MAX_CONSECUTIVE_LOSSES");
    evaluations.push({
      code: "MAX_CONSECUTIVE_LOSSES",
      action: act.action,
      fired: true,
      message: `${consecutiveLosses} consecutive losing trades reached the configured maximum ${profile.maxConsecutiveLosses}.`,
      details: {
        consecutiveLosses: String(consecutiveLosses),
        maxConsecutiveLosses: String(profile.maxConsecutiveLosses),
      },
    });
    if (profile.lossStreakRiskReductionPercent !== null) {
      const act2 = resolveRuleAction(profile, "LOSS_STREAK");
      evaluations.push({
        code: "LOSS_STREAK",
        action: "WARN",
        fired: true,
        message: `Loss-streak risk reduction active: the per-trade budget is reduced by ${profile.lossStreakRiskReductionPercent}% (reduction only — risk is never increased after losses).`,
        details: { reductionPercent: String(profile.lossStreakRiskReductionPercent) },
      });
      void act2;
    }
  }

  // ── Trade frequency (daily cap) ────────────────────────────────────────────
  if (profile.maxTradesPerDay !== null && input.tradesToday >= profile.maxTradesPerDay) {
    const act = resolveRuleAction(profile, "MAX_TRADES_PER_DAY");
    evaluations.push({
      code: "MAX_TRADES_PER_DAY",
      action: act.action,
      fired: true,
      message: `${input.tradesToday} trades today reached the configured maximum ${profile.maxTradesPerDay}.`,
      details: {
        tradesToday: String(input.tradesToday),
        maxTradesPerDay: String(profile.maxTradesPerDay),
      },
    });
  }

  // ── Cooldown after violations ──────────────────────────────────────────────
  let cooldownUntil: Date | null = null;
  if (profile.cooldownMinutes !== null && input.lastViolationAt !== null) {
    cooldownUntil = new Date(input.lastViolationAt.getTime() + profile.cooldownMinutes * 60_000);
    if (input.now < cooldownUntil) {
      const act = resolveRuleAction(profile, "COOLDOWN_ACTIVE");
      evaluations.push({
        code: "COOLDOWN_ACTIVE",
        action: act.action,
        fired: true,
        message: `Cooldown active until ${cooldownUntil.toISOString()} (${profile.cooldownMinutes} min after the last rule violation).`,
        details: {
          cooldownUntil: cooldownUntil.toISOString(),
          cooldownMinutes: String(profile.cooldownMinutes),
        },
      });
    }
  }

  // ── Lockout (issued after CRITICAL violations, time-boxed) ─────────────────
  if (input.lockoutUntil !== null && input.now < input.lockoutUntil) {
    const act = resolveRuleAction(profile, "ACTIVE_LOCKOUT");
    evaluations.push({
      code: "ACTIVE_LOCKOUT",
      action: act.action,
      fired: true,
      message: `Trading lockout is active until ${input.lockoutUntil.toISOString()}.`,
      details: { lockoutUntil: input.lockoutUntil.toISOString() },
    });
  }

  // Quality-vs-outcome disclosure (§12).
  const planBroken = input.closedTrades.filter((t) => t.followedPlan === false).length;
  if (planBroken > 0) {
    assumptions.push(
      `${planBroken} recent trade(s) violated the plan — tracked as QUALITY issues separately from P&L outcomes.`,
    );
  }

  return { consecutiveLosses, streakActive, evaluations, assumptions, cooldownUntil };
}
