/**
 * Phase 7 — Plan ↔ MT5 position matching (spec §12).
 *
 * A synchronization match is a REVIEW SUGGESTION, never an automatic link:
 * the user confirms (and can reverse) every plan↔position association. The
 * score combines account-agnostic identity criteria — symbol, direction,
 * volume, entry price and execution time — because "symbol alone" is
 * explicitly NOT sufficient (§12). Pure function; no DB, no clock.
 */

export type MatchStrength = "STRONG" | "POSSIBLE" | "WEAK" | "REJECT";

export interface PlanMatchFingerprint {
  /** Normalized plan symbol (EURUSD). */
  symbol: string;
  direction: "BUY" | "SELL";
  plannedEntry: number | null;
  plannedVolume: number | null;
  /** When the trader planned to enter (ISO); null = no time window. */
  plannedEntryTime: string | null;
  /** When the plan was recorded as executed (ISO); null = unknown. */
  executedAt: string | null;
}

export interface PositionMatchFingerprint {
  /** Mt5Position id (or ticket) for the suggestion row. */
  positionId: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  volumeLots: number;
  entryPrice: number;
  openTime: string;
}

export interface MatchSuggestion {
  positionId: string;
  score: number;
  strength: MatchStrength;
  /** Criteria that matched (for the review UI). */
  matched: string[];
  /** Criteria that disagreed (for the review UI). */
  mismatches: string[];
}

const WEIGHTS = {
  SYMBOL: 30,
  DIRECTION: 25,
  VOLUME: 20,
  PRICE: 15,
  TIME: 10,
} as const;

/** Score one candidate. Symbol mismatch rejects outright (§12). */
export function scorePlanPositionMatch(
  plan: PlanMatchFingerprint,
  position: PositionMatchFingerprint,
): MatchSuggestion {
  const matched: string[] = [];
  const mismatches: string[] = [];
  let score = 0;

  if (normalize(plan.symbol) !== normalize(position.symbol)) {
    return {
      positionId: position.positionId,
      score: 0,
      strength: "REJECT",
      matched,
      mismatches: [`symbol differs: ${plan.symbol} vs ${position.symbol}`],
    };
  }
  score += WEIGHTS.SYMBOL;
  matched.push("symbol");

  if ((plan.direction === "BUY" ? "LONG" : "SHORT") === position.direction) {
    score += WEIGHTS.DIRECTION;
    matched.push("direction");
  } else {
    mismatches.push(`direction differs: plan ${plan.direction} vs position ${position.direction}`);
  }

  // Volume: exact-ish (≤ max(0.01, 5%) off) full credit; ≤ 20% off half.
  if (plan.plannedVolume != null && plan.plannedVolume > 0) {
    const tolerance = Math.max(0.01, plan.plannedVolume * 0.05);
    const diff = Math.abs(position.volumeLots - plan.plannedVolume);
    if (diff <= tolerance) {
      score += WEIGHTS.VOLUME;
      matched.push(`volume (${position.volumeLots} vs planned ${plan.plannedVolume})`);
    } else if (diff <= plan.plannedVolume * 0.2) {
      score += WEIGHTS.VOLUME / 2;
      matched.push(`volume close (${position.volumeLots} vs planned ${plan.plannedVolume})`);
    } else {
      mismatches.push(
        `volume differs: position ${position.volumeLots} vs planned ${plan.plannedVolume}`,
      );
    }
  }

  // Entry price: relative deviation.
  if (plan.plannedEntry != null && plan.plannedEntry > 0 && position.entryPrice > 0) {
    const relDev = Math.abs(position.entryPrice - plan.plannedEntry) / plan.plannedEntry;
    if (relDev <= 0.001) {
      score += WEIGHTS.PRICE;
      matched.push(`entry price (${position.entryPrice} vs planned ${plan.plannedEntry})`);
    } else if (relDev <= 0.003) {
      score += WEIGHTS.PRICE / 2;
      matched.push(`entry price near (${position.entryPrice} vs planned ${plan.plannedEntry})`);
    } else {
      mismatches.push(
        `entry price differs: position ${position.entryPrice} vs planned ${plan.plannedEntry}`,
      );
    }
  }

  // Time: the plan's execution anchor (explicit exec time, else planned time).
  const anchorIso = plan.executedAt ?? plan.plannedEntryTime;
  if (anchorIso != null) {
    const anchor = new Date(anchorIso).getTime();
    const open = new Date(position.openTime).getTime();
    if (!Number.isNaN(anchor) && !Number.isNaN(open)) {
      const diffMin = Math.abs(open - anchor) / 60_000;
      if (diffMin <= 30) {
        score += WEIGHTS.TIME;
        matched.push(`time within ${Math.round(diffMin)} min`);
      } else if (diffMin <= 6 * 60) {
        score += WEIGHTS.TIME / 2;
        matched.push(`time within ${Math.round(diffMin / 60)} h`);
      } else {
        mismatches.push(`time differs by ${Math.round(diffMin / 60)} h`);
      }
    }
  }

  const strength: MatchStrength =
    score >= 75 ? "STRONG" : score >= 50 ? "POSSIBLE" : score > 0 ? "WEAK" : "REJECT";
  // A direction disagreement NEVER surfaces as STRONG — the trader must
  // consciously review it (§12: matching is reviewable, never automatic).
  const capped = strength === "STRONG" && !matched.includes("direction") ? "POSSIBLE" : strength;
  return { positionId: position.positionId, score, strength: capped, matched, mismatches };
}

/**
 * Rank candidates for the review UI (§12): STRONG first, then score desc.
 * The caller displays every suggestion — including mismatches — so the
 * confirmation stays an informed human decision.
 */
export function rankPlanPositionMatches(
  plan: PlanMatchFingerprint,
  positions: readonly PositionMatchFingerprint[],
): MatchSuggestion[] {
  return positions
    .map((p) => scorePlanPositionMatch(plan, p))
    .filter((s) => s.strength !== "REJECT")
    .sort((a, b) => b.score - a.score);
}

function normalize(symbol: string): string {
  // Same conservative decoration strip as the MT5 ingest normalizer:
  // broker tags like ".m" / "-pro" are dropped, everything else is kept.
  const upper = symbol.trim().toUpperCase();
  const decor = upper.match(/^([A-Z0-9]{2,12})(?:[.\-][A-Z0-9]{1,8})+$/);
  return decor ? decor[1] : upper;
}
