/**
 * Phase 3 — Forex Instrument Specification System.
 *
 * The single source of truth for what the forex calculation engine knows
 * about an instrument: pip/tick geometry, contract size, broker volume
 * constraints, trading status and where the numbers came from.
 *
 * Design rules (docs/forex/FOREX_INSTRUMENT_SPECIFICATION.md):
 *   - NOTHING about lots, pips or contracts is hardcoded per-instrument in
 *     the calculation modules. Every calculator reads these specs.
 *   - Broker specifications differ. XAUUSD contract sizes and volume limits
 *     are the classic example — specs carry an optional broker context and a
 *     `source` so the origin of every number is auditable.
 *   - The interface is deliberately shaped like what an MT5 bridge returns
 *     (symbol / contract size / volume step / digits) so a future MT5
 *     integration populates the same structure without a translation layer.
 *   - Like everything in `src/lib/`, this module is framework-free: no DB,
 *     no Prisma import, no React — pure types, Zod validation and pure
 *     functions, unit-testable in isolation.
 */
import { z } from "zod";

// ─── Core types ──────────────────────────────────────────────────────────────

/** Asset class of a forex-family instrument. */
export const FOREX_ASSET_CLASSES = [
  "MAJOR",
  "MINOR",
  "EXOTIC",
  "METAL",
  "ENERGY",
  "INDEX_CFD",
  "CRYPTO_CFD",
] as const;
export type ForexAssetClass = (typeof FOREX_ASSET_CLASSES)[number];

/** Whether a broker currently allows trading the instrument. */
export const FOREX_TRADING_STATUSES = ["ACTIVE", "CLOSE_ONLY", "SUSPENDED", "DISABLED"] as const;
export type ForexTradingStatus = (typeof FOREX_TRADING_STATUSES)[number];

/** Where a specification came from. */
export const SPEC_SOURCES = [
  "BUILTIN_DEFAULT",
  "DB_INSTRUMENT",
  "BROKER_OVERRIDE",
  "MT5_BRIDGE",
  "MANUAL_ENTRY",
] as const;
export type SpecSource = (typeof SPEC_SOURCES)[number];

/**
 * A complete, broker-contextual instrument specification.
 *
 * Money-precision fields are Decimal-friendly inputs (string | number) in
 * the Zod schema; the resolved spec exposes them as plain `number`s after
 * validation — every spec value is a config constant, never an accumulated
 * float, so number precision is safe here. All *arithmetic* on prices, pips
 * and money happens with Decimal in the calculation modules.
 */
export interface ForexInstrumentSpec {
  /** Trading symbol, broker spelling preserved (EURUSD, XAUUSD, EURUSD.m…). */
  symbol: string;
  /** Human label (e.g. "Euro / US Dollar"). */
  displayName: string;
  /** ISO base currency (EUR). Metals use XAU / XAG. */
  base: string;
  /** ISO quote (profit) currency (USD). */
  quote: string;
  assetClass: ForexAssetClass;
  /** One pip in price terms (0.0001 majors, 0.01 JPY pairs, 0.01 gold). */
  pipSize: number;
  /** One pipette / point = pipSize ÷ 10 by default; some brokers differ. */
  pipetteSize: number;
  /** Minimum price increment the broker quotes (tick size). */
  tickSize: number;
  /** Quote digits (5 majors, 3 JPY, 2 gold) — display + rounding. */
  pricePrecision: number;
  /** Units of base currency per 1.0 standard lot (100 000 FX, 100 oz XAU). */
  contractSize: number;
  /** Smallest tradable volume in lots. */
  volumeMin: number;
  /** Largest tradable volume in lots. */
  volumeMax: number;
  /** Volume granularity in lots (0.01 = micro-lot steps). */
  volumeStep: number;
  /**
   * Broker margin rate as a fraction of notional (0.0033 ≈ 1:300 leverage).
   * Null = unknown — the margin calculator then needs an explicit leverage.
   */
  marginRatePct: number | null;
  /** Broker maximum leverage for this instrument, informational. */
  maxLeverage: number | null;
  /** Commission per standard lot per side, in ACCOUNT currency (null=unknown). */
  commissionPerLot: number | null;
  /** Swap per lot per night for LONG / SHORT, in quote or account currency (null=unknown). */
  swapLong: number | null;
  swapShort: number | null;
  tradingStatus: ForexTradingStatus;
  /** Provenance of the numbers (BUILTIN_DEFAULT, MT5_BRIDGE, …). */
  source: SpecSource;
  /** Broker context when the spec is broker-specific (null = generic). */
  brokerName: string | null;
  /** When the spec was last refreshed from its source. */
  updatedAt: string; // ISO timestamp — specs are data, keep them serializable
}

// ─── Zod validation (system boundary + tests + future API) ──────────────────

export const forexInstrumentSpecSchema = z.object({
  symbol: z
    .string()
    .min(2)
    .max(30)
    .regex(/^[A-Z0-9.\-_]+$/i, "Symbol must be alphanumeric"),
  displayName: z.string().min(1).max(80),
  base: z
    .string()
    .min(2)
    .max(10)
    .regex(/^[A-Z]{2,10}$/i, "Base must be a currency code"),
  quote: z
    .string()
    .min(2)
    .max(10)
    .regex(/^[A-Z]{2,10}$/i, "Quote must be a currency code"),
  assetClass: z.enum(FOREX_ASSET_CLASSES),
  pipSize: z.number().positive().max(1000),
  pipetteSize: z.number().positive().max(1000),
  tickSize: z.number().positive().max(1000),
  pricePrecision: z.number().int().min(0).max(10),
  contractSize: z.number().positive().max(1_000_000_000),
  volumeMin: z.number().positive().max(10_000),
  volumeMax: z.number().positive().max(1_000_000),
  volumeStep: z.number().positive().max(10_000),
  marginRatePct: z.number().positive().max(1).nullable(),
  maxLeverage: z.number().int().positive().max(10_000).nullable(),
  commissionPerLot: z.number().min(0).max(100_000).nullable(),
  swapLong: z.number().min(-100_000).max(100_000).nullable(),
  swapShort: z.number().min(-100_000).max(100_000).nullable(),
  tradingStatus: z.enum(FOREX_TRADING_STATUSES),
  source: z.enum(SPEC_SOURCES),
  brokerName: z.string().max(80).nullable(),
  updatedAt: z.string().datetime({ offset: true }).or(z.string().datetime()),
});

/**
 * Input shape accepted by `resolveInstrumentSpec` — everything except the
 * identity/audit fields can be overridden; identity fields are required.
 * Numeric fields accept strings too (DB NUMERIC / MT5 strings arrive as
 * text at real boundaries).
 */
const numericInput = z.union([z.number(), z.string()]).transform((v) => Number(v));

export const forexInstrumentSpecInputSchema = z.object({
  symbol: z.string().min(2).max(30),
  displayName: z.string().min(1).max(80).optional(),
  base: z.string().min(2).max(10).optional(),
  quote: z.string().min(2).max(10).optional(),
  assetClass: z.enum(FOREX_ASSET_CLASSES).optional(),
  pipSize: numericInput.optional(),
  pipetteSize: numericInput.optional(),
  tickSize: numericInput.optional(),
  pricePrecision: numericInput.optional(),
  contractSize: numericInput.optional(),
  volumeMin: numericInput.optional(),
  volumeMax: numericInput.optional(),
  volumeStep: numericInput.optional(),
  marginRatePct: z.union([numericInput, z.null()]).optional(),
  maxLeverage: z.union([numericInput, z.null()]).optional(),
  commissionPerLot: z.union([numericInput, z.null()]).optional(),
  swapLong: z.union([numericInput, z.null()]).optional(),
  swapShort: z.union([numericInput, z.null()]).optional(),
  tradingStatus: z.enum(FOREX_TRADING_STATUSES).optional(),
  source: z.enum(SPEC_SOURCES).optional(),
  brokerName: z.string().max(80).nullable().optional(),
  updatedAt: z.string().optional(),
});

export type ForexInstrumentSpecInput = z.input<typeof forexInstrumentSpecInputSchema>;

// ─── Built-in default specifications ─────────────────────────────────────────
//
// Industry-standard retail values (MT5-typical). They are DEFAULTS, not
// truth: `resolveInstrumentSpec` lets a broker/DB/MT5 override every number,
// and every result carries `source` + `updatedAt` so the UI can disclose
// where the numbers came from. XAUUSD is the canonical "brokers disagree"
// instrument — contract size 100 oz and 2-digit pricing is the most common
// retail convention, but 10 oz contracts and 3-digit quotes exist.

const DEFAULT_SPEC_RAW = {
  tradingStatus: "ACTIVE",
  source: "BUILTIN_DEFAULT",
  brokerName: null,
} as const;

const isoNow = (): string => new Date("2026-11-24T00:00:00.000Z").toISOString();

function fxPair(
  symbol: string,
  displayName: string,
  base: string,
  quote: string,
  assetClass: ForexAssetClass,
  overrides: Partial<ForexInstrumentSpecInput> = {},
): ForexInstrumentSpecInput {
  return {
    symbol,
    displayName,
    base,
    quote,
    assetClass,
    pipSize: 0.0001,
    pipetteSize: 0.00001,
    tickSize: 0.00001,
    pricePrecision: 5,
    contractSize: 100_000,
    volumeMin: 0.01,
    volumeMax: 100,
    volumeStep: 0.01,
    marginRatePct: null,
    maxLeverage: 500,
    commissionPerLot: null,
    swapLong: null,
    swapShort: null,
    ...overrides,
    ...DEFAULT_SPEC_RAW,
  };
}

function jpyPair(
  symbol: string,
  displayName: string,
  base: string,
  assetClass: ForexAssetClass,
  overrides: Partial<ForexInstrumentSpecInput> = {},
): ForexInstrumentSpecInput {
  return fxPair(symbol, displayName, base, "JPY", assetClass, {
    pipSize: 0.01,
    pipetteSize: 0.001,
    tickSize: 0.001,
    pricePrecision: 3,
    ...overrides,
  });
}

/** The Phase 3 default instrument set (spec §4 example list). */
export const DEFAULT_FOREX_INSTRUMENTS: readonly ForexInstrumentSpecInput[] = [
  fxPair("EURUSD", "Euro / US Dollar", "EUR", "USD", "MAJOR"),
  fxPair("GBPUSD", "British Pound / US Dollar", "GBP", "USD", "MAJOR"),
  jpyPair("USDJPY", "US Dollar / Japanese Yen", "USD", "MAJOR"),
  jpyPair("EURJPY", "Euro / Japanese Yen", "EUR", "MINOR"),
  jpyPair("GBPJPY", "British Pound / Japanese Yen", "GBP", "MINOR"),
  fxPair("AUDUSD", "Australian Dollar / US Dollar", "AUD", "USD", "MAJOR"),
  fxPair("USDCAD", "US Dollar / Canadian Dollar", "USD", "CAD", "MAJOR"),
  // Gold — deliberately NOT assumed identical across brokers: contract size,
  // volume limits and pip conventions differ. Overridable via broker specs.
  fxPair("XAUUSD", "Gold / US Dollar", "XAU", "USD", "METAL", {
    pipSize: 0.01,
    pipetteSize: 0.001,
    tickSize: 0.01,
    pricePrecision: 2,
    contractSize: 100, // troy ounces per standard lot — varies by broker!
    volumeMin: 0.01,
    volumeMax: 20,
    volumeStep: 0.01,
  }),
];

// ─── Resolution: defaults + broker/DB/MT5 overrides ─────────────────────────

export type SpecResolutionResult =
  | { ok: true; spec: ForexInstrumentSpec; warnings: SpecWarning[] }
  | { ok: false; errors: SpecError[]; warnings: SpecWarning[] };

export interface SpecWarning {
  code:
    | "PIP_MISMATCH"
    | "NO_BUILTIN_DEFAULT"
    | "VOLUME_GRID_SUSPECT"
    | "UNKNOWN_MARGIN_RATE"
    | "UNKNOWN_SWAP"
    | "UNKNOWN_COMMISSION"
    | "INACTIVE_INSTRUMENT";
  message: string;
}

export interface SpecError {
  code:
    | "UNKNOWN_SYMBOL"
    | "INVALID_SPEC"
    | "PIP_NOT_TENTH_OF_TICK"
    | "BAD_VOLUME_GRID"
    | "BAD_BASE_QUOTE";
  message: string;
}

/** Find the built-in default spec for a symbol (case-insensitive). */
export function findDefaultSpec(symbol: string): ForexInstrumentSpecInput | null {
  const upper = symbol.trim().toUpperCase();
  return DEFAULT_FOREX_INSTRUMENTS.find((s) => s.symbol.toUpperCase() === upper) ?? null;
}

/**
 * Resolve a full spec from a (possibly partial) input over the built-in
 * default for that symbol. Unknown symbols are rejected — the engine never
 * invents precision for an instrument it has no specification for (rule §3:
 * avoid invented precision).
 *
 * `override` fields (DB Instrument row, broker spec, MT5 bridge payload)
 * win over defaults; pipetteSize is derived (pipSize ÷ 10) when absent.
 */
export function resolveInstrumentSpec(input: ForexInstrumentSpecInput): SpecResolutionResult {
  const warnings: SpecWarning[] = [];
  const errors: SpecError[] = [];

  // Normalize boundary input (strings from DB rows / MT5 payloads) via Zod.
  const parsedInput = forexInstrumentSpecInputSchema.safeParse(input);
  if (!parsedInput.success) {
    return {
      ok: false,
      errors: [
        {
          code: "INVALID_SPEC",
          message: `Instrument spec input failed validation: ${parsedInput.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")}`,
        },
      ],
      warnings,
    };
  }
  const provided = parsedInput.data as Record<string, unknown>;

  const base = findDefaultSpec(String(provided.symbol));
  // No invented precision (spec §3): a symbol with no built-in default must
  // come with a COMPLETE specification — pip geometry, contract size and the
  // volume grid cannot be guessed for an instrument nobody has described.
  const CRITICAL_FIELDS = [
    "pipSize",
    "contractSize",
    "volumeMin",
    "volumeMax",
    "volumeStep",
  ] as const;
  if (!base && CRITICAL_FIELDS.some((f) => provided[f] === undefined)) {
    return {
      ok: false,
      errors: [
        {
          code: "INVALID_SPEC",
          message: `Unknown instrument "${String(provided.symbol)}" with an incomplete specification (missing: ${CRITICAL_FIELDS.filter((f) => provided[f] === undefined).join(", ")}). Provide the full broker/MT5 spec — precision is never invented.`,
        },
      ],
      warnings,
    };
  }
  // Provided values override defaults; absent (undefined) keys do not.
  const overrides = Object.fromEntries(Object.entries(provided).filter(([, v]) => v !== undefined));
  const merged: Record<string, unknown> = { ...(base ?? {}), ...overrides };
  if (!base) {
    warnings.push({
      code: "NO_BUILTIN_DEFAULT",
      message: `No built-in default for ${provided.symbol}; spec must be fully provided by the source (${String(provided.source ?? "unknown")}).`,
    });
  }

  // Defaults for anything still missing on a non-builtin symbol.
  const num = (v: unknown, fallback: number): number => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const numOrNull = (v: unknown): number | null => {
    if (v === undefined || v === null) return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const pipSize = num(merged.pipSize, 0.0001);
  const pipetteSize = num(merged.pipetteSize, pipSize / 10);
  const tickSize = num(merged.tickSize, pipetteSize);
  const pricePrecision = num(merged.pricePrecision, Math.max(0, Math.round(-Math.log10(tickSize))));
  const specCandidate: ForexInstrumentSpec = {
    symbol: String(merged.symbol).toUpperCase(),
    displayName: String(merged.displayName ?? merged.symbol).toUpperCase(),
    base: typeof merged.base === "string" && merged.base ? merged.base.toUpperCase() : "",
    quote: typeof merged.quote === "string" && merged.quote ? merged.quote.toUpperCase() : "",
    assetClass: (merged.assetClass as ForexAssetClass) ?? "MAJOR",
    pipSize,
    pipetteSize,
    tickSize,
    pricePrecision,
    contractSize: num(merged.contractSize, 100_000),
    volumeMin: num(merged.volumeMin, 0.01),
    volumeMax: num(merged.volumeMax, 100),
    volumeStep: num(merged.volumeStep, 0.01),
    marginRatePct: numOrNull(merged.marginRatePct),
    maxLeverage: numOrNull(merged.maxLeverage),
    commissionPerLot: numOrNull(merged.commissionPerLot),
    swapLong: numOrNull(merged.swapLong),
    swapShort: numOrNull(merged.swapShort),
    tradingStatus: (merged.tradingStatus as ForexTradingStatus) ?? "ACTIVE",
    source: (merged.source as SpecSource) ?? "BUILTIN_DEFAULT",
    brokerName: (merged.brokerName as string | null) ?? null,
    updatedAt: typeof merged.updatedAt === "string" ? merged.updatedAt : isoNow(),
  };

  // ── Sanity gates ───────────────────────────────────────────────────────────
  const parsed = forexInstrumentSpecSchema.safeParse(specCandidate);
  if (!parsed.success) {
    errors.push({
      code: "INVALID_SPEC",
      message: `Instrument spec failed validation: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    });
  }

  if (specCandidate.base === specCandidate.quote) {
    errors.push({
      code: "BAD_BASE_QUOTE",
      message: `Base and quote currency must differ (${specCandidate.base}).`,
    });
  }

  // Pip must sit on the tick grid (pip = N × tick, N ≥ 1). Guards against a
  // spec where pipSize < tickSize, which would make pip distances unquotable.
  const ticksPerPip = specCandidate.pipSize / specCandidate.tickSize;
  if (!Number.isFinite(ticksPerPip) || ticksPerPip < 1 - 1e-9) {
    errors.push({
      code: "PIP_NOT_TENTH_OF_TICK",
      message: `pipSize (${specCandidate.pipSize}) must be ≥ tickSize (${specCandidate.tickSize}).`,
    });
  } else if (Math.abs(ticksPerPip - Math.round(ticksPerPip)) > 1e-9) {
    warnings.push({
      code: "PIP_MISMATCH",
      message: `pipSize is not a whole multiple of tickSize (${ticksPerPip.toFixed(4)}×) — unusual spec, verify broker data.`,
    });
  }

  // Volume grid: min must sit on the step grid and max ≥ min.
  const stepsFromZero = specCandidate.volumeMin / specCandidate.volumeStep;
  if (Math.abs(stepsFromZero - Math.round(stepsFromZero)) > 1e-9) {
    warnings.push({
      code: "VOLUME_GRID_SUSPECT",
      message: `volumeMin (${specCandidate.volumeMin}) is not a multiple of volumeStep (${specCandidate.volumeStep}) — normalization will use min + k×step.`,
    });
  }
  if (specCandidate.volumeMax < specCandidate.volumeMin) {
    errors.push({
      code: "BAD_VOLUME_GRID",
      message: `volumeMax (${specCandidate.volumeMax}) < volumeMin (${specCandidate.volumeMin}).`,
    });
  }

  if (specCandidate.tradingStatus !== "ACTIVE") {
    warnings.push({
      code: "INACTIVE_INSTRUMENT",
      message: `Trading status is ${specCandidate.tradingStatus} — sizing/margin results are informational only.`,
    });
  }
  if (specCandidate.marginRatePct == null && specCandidate.maxLeverage == null) {
    warnings.push({
      code: "UNKNOWN_MARGIN_RATE",
      message: "No margin rate or leverage in spec — margin estimates need explicit leverage.",
    });
  }
  if (specCandidate.commissionPerLot == null) {
    warnings.push({
      code: "UNKNOWN_COMMISSION",
      message:
        "commissionPerLot unknown — cost-inclusive sizing treats costs as 0 unless supplied.",
    });
  }
  if (specCandidate.swapLong == null || specCandidate.swapShort == null) {
    warnings.push({
      code: "UNKNOWN_SWAP",
      message: "Swap rates unknown in spec — overnight costs are not included in estimates.",
    });
  }

  if (errors.length > 0) return { ok: false, errors, warnings };
  return { ok: true, spec: specCandidate, warnings };
}

/**
 * Broker-contextual lookup: pick the most specific spec for (symbol, broker).
 * `brokerName` null means the generic/default table. A broker override beats
 * the generic default; identical precedence ties resolve first-found.
 */
export function selectSpecForBroker(
  candidates: ForexInstrumentSpecInput[],
  symbol: string,
  brokerName: string | null,
): ForexInstrumentSpecInput | null {
  const upper = symbol.trim().toUpperCase();
  const matching = candidates.filter((c) => c.symbol.toUpperCase() === upper);
  if (brokerName) {
    const brokerSpecific = matching.find(
      (c) => c.brokerName?.toUpperCase() === brokerName.toUpperCase(),
    );
    if (brokerSpecific) return brokerSpecific;
  }
  return matching.find((c) => c.brokerName == null) ?? matching[0] ?? null;
}
