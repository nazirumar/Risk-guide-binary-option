/**
 * Phase 4 — Correlation risk engine (spec §10).
 *
 * Data comes EXCLUSIVELY through the `CorrelationDataInput` interface — a
 * future market-data provider supplies historical price-return series. The
 * engine never invents values; missing/short/bad series produce
 * INSUFFICIENT_DATA or INVALID_SERIES results, not fabricated coefficients.
 *
 * Pearson correlation over the supplied return series with configurable
 * lookback + minimum observation count. Caveats carried into every result
 * (§10 "Important"): correlation is not constant; positive correlation is
 * not identical risk; negative correlation does not guarantee protection.
 * Correlation is a RISK WARNING, not a hedge calculation.
 */
export interface CorrelationSeriesInput {
  symbol: string;
  /** Historical price RETURNS (e.g. daily log/pct changes), oldest first. */
  returns: number[];
  /** When the series ends (data timestamp, disclosure). */
  asOf: Date;
  source: string;
}

export type CorrelationStatus = "OK" | "INSUFFICIENT_DATA" | "INVALID_SERIES";

export interface CorrelationPairResult {
  symbolA: string;
  symbolB: string;
  status: CorrelationStatus;
  /** Pearson r in [−1, 1] (null unless status OK). */
  coefficient: number | null;
  observationsUsed: number;
  lookbackApplied: number;
  dataTimestamp: string;
  sources: string[];
  /** Directional exposure concentration of OPEN positions on this pair. */
  concentrationWarning?: string;
  caveat: string;
}

export interface CorrelationGroup {
  symbols: string[];
  /** Weakest |r| inside the group (disclosure of group tightness). */
  weakestCoefficient: number;
}

export interface CorrelationAnalysis {
  pairs: CorrelationPairResult[];
  /** Symbol groups with |r| ≥ threshold (concentration candidates). */
  groups: CorrelationGroup[];
  evaluationCodes: {
    code: "CORRELATION_CONCENTRATION";
    fired: boolean;
    details?: Record<string, string>;
  }[];
  assumptions: string[];
}

const CAVEAT =
  "Correlation is historical and not constant: positive correlation is not identical risk and negative correlation does not guarantee protection — a warning, not a hedge calculation.";

/**
 * Pearson coefficient of two numeric series (pure, deterministic).
 * Returns null for length mismatch, NaN inputs, or zero variance.
 */
export function pearson(x: readonly number[], y: readonly number[]): number | null {
  if (x.length !== y.length || x.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) return null;
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / x.length;
  const my = sy / y.length;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < x.length; i++) {
    const a = x[i] - mx;
    const b = y[i] - my;
    num += a * b;
    dx2 += a * a;
    dy2 += b * b;
  }
  if (dx2 === 0 || dy2 === 0) return null; // constant series — undefined correlation
  const r = num / Math.sqrt(dx2 * dy2);
  return Math.max(-1, Math.min(1, r));
}

/**
 * Pairwise correlation analysis over supplied series + OPEN-position
 * concentration. `lookback` trims every series to its LAST N observations
 * (after the provider's own windowing). Groups: symbols connected by
 * |r| ≥ threshold are merged (union-find) into concentration groups.
 */
export function analyzeCorrelation(
  series: readonly CorrelationSeriesInput[],
  positions: readonly { symbol: string; direction: "LONG" | "SHORT" }[],
  options: {
    lookback: number;
    minObservations: number;
    /** |r| threshold for group membership (profile.correlationThreshold). */
    threshold: number;
    now: Date;
  },
): CorrelationAnalysis {
  const assumptions: string[] = [];
  const pairs: CorrelationPairResult[] = [];

  // Trim + validate every series once. Series containing non-finite values
  // are flagged INVALID_SERIES (strict data-quality gate — never silently
  // repaired, per §10).
  const trimmed = series.map((s) => {
    const window = s.returns.slice(Math.max(0, s.returns.length - options.lookback));
    const hasInvalid = window.some((v) => !Number.isFinite(v));
    return { input: s, window, hasInvalid };
  });
  for (const t of trimmed) {
    if (t.hasInvalid)
      assumptions.push(
        `${t.input.symbol}: series contains non-finite values — marked INVALID_SERIES, not repaired.`,
      );
  }

  for (let i = 0; i < trimmed.length; i++) {
    for (let j = i + 1; j < trimmed.length; j++) {
      const a = trimmed[i];
      const b = trimmed[j];
      const n = Math.min(a.window.length, b.window.length);
      const r =
        a.hasInvalid || b.hasInvalid
          ? null
          : pearson(a.window.slice(a.window.length - n), b.window.slice(b.window.length - n));

      let status: CorrelationStatus;
      if (n < options.minObservations) status = "INSUFFICIENT_DATA";
      else if (r === null) status = "INVALID_SERIES";
      else status = "OK";

      const positionsOnPair = positions.filter(
        (p) => p.symbol === a.input.symbol || p.symbol === b.input.symbol,
      );
      const sameWay =
        positionsOnPair.filter((p) => p.direction === "LONG").length > 0 &&
        positionsOnPair.filter((p) => p.direction === "SHORT").length > 0;
      const rAbs = r !== null ? Math.abs(r) : null;
      let concentrationWarning: string | undefined;
      if (
        status === "OK" &&
        rAbs !== null &&
        rAbs >= options.threshold &&
        positionsOnPair.length >= 2
      ) {
        concentrationWarning = sameWay
          ? `Open positions on ${a.input.symbol} and ${b.input.symbol} are OPPOSED but |r|=${rAbs.toFixed(2)} — negative correlation does not guarantee protection.`
          : `Open positions on ${a.input.symbol} and ${b.input.symbol} lean the same way with |r|=${rAbs.toFixed(2)} — concentrated directional exposure.`;
      }

      pairs.push({
        symbolA: a.input.symbol,
        symbolB: b.input.symbol,
        status,
        coefficient: status === "OK" ? r : null,
        observationsUsed: n,
        lookbackApplied: options.lookback,
        dataTimestamp: (a.input.asOf > b.input.asOf ? a.input.asOf : b.input.asOf).toISOString(),
        sources: [a.input.source, b.input.source],
        concentrationWarning,
        caveat: CAVEAT,
      });
    }
  }

  // ── Grouping (union-find over qualifying pairs) ────────────────────────────
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const union = (x: string, y: string) => {
    parent.set(find(x), find(y));
  };
  for (const s of trimmed) parent.set(s.input.symbol, s.input.symbol);
  for (const p of pairs) {
    if (p.coefficient !== null && Math.abs(p.coefficient) >= options.threshold)
      union(p.symbolA, p.symbolB);
  }
  const groupMap = new Map<string, { symbols: Set<string>; weakest: number }>();
  for (const p of pairs) {
    if (p.coefficient === null || Math.abs(p.coefficient) < options.threshold) continue;
    const root = find(p.symbolA);
    const g = groupMap.get(root) ?? { symbols: new Set<string>(), weakest: 1 };
    g.symbols.add(p.symbolA);
    g.symbols.add(p.symbolB);
    g.weakest = Math.min(g.weakest, Math.abs(p.coefficient));
    groupMap.set(root, g);
  }
  const groups: CorrelationGroup[] = [...groupMap.values()]
    .filter((g) => g.symbols.size >= 2)
    .map((g) => ({ symbols: [...g.symbols].sort(), weakestCoefficient: g.weakest }))
    .sort((a, b) => b.weakestCoefficient - a.weakestCoefficient);

  // ── Open-position concentration events ─────────────────────────────────────
  const evaluationCodes: CorrelationAnalysis["evaluationCodes"] = [];
  for (const g of groups) {
    const openOnGroup = positions.filter((p) => g.symbols.includes(p.symbol));
    if (openOnGroup.length >= 2) {
      evaluationCodes.push({
        code: "CORRELATION_CONCENTRATION",
        fired: true,
        details: {
          symbols: g.symbols.join(","),
          weakestCoefficient: g.weakestCoefficient.toFixed(2),
          openPositions: String(openOnGroup.length),
          threshold: options.threshold.toFixed(2),
          observations: String(options.lookback),
        },
      });
    }
  }
  const insufficient = pairs.filter((p) => p.status === "INSUFFICIENT_DATA").length;
  if (insufficient > 0) {
    assumptions.push(
      `${insufficient} pair(s) returned INSUFFICIENT_DATA — no correlation value was invented for them.`,
    );
  }

  return { pairs, groups, evaluationCodes, assumptions };
}
