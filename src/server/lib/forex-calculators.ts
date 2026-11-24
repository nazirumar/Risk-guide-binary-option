/**
 * Phase 3 — Forex calculator service layer.
 *
 * Orchestrates the pure calculation engines (src/lib/forex/*) with the
 * application's real context:
 *   - account lookup is ALWAYS scoped by userId (rule #3 — a caller can
 *     only calculate against its own accounts);
 *   - the account's currency (marginCurrency ?? currency) is the default
 *     account currency for every conversion;
 *   - instrument specifications come from the DB Instrument row when it
 *     carries broker data, else from the built-in defaults;
 *   - exchange rates arrive through the explicit FxRateProvider interface.
 *
 * RATE DATA SOURCE (explicit, not live): Phase 3 ships a static reference
 * table, every rate flagged `estimated: true` + `source: "STATIC_REFERENCE"`.
 * Results built on it disclose that everywhere. A future MT5 bridge / admin
 * feed implements the same FxRateProvider interface — zero engine changes.
 */
import { z } from "zod";
import { db } from "@/lib/db";
import {
  calculateForexPnl,
  calculatePipValue,
  calculatePositionSize,
  convertCurrency,
  DEFAULT_FOREX_INSTRUMENTS,
  estimateMargin,
  evaluateSlTp,
  pipDistance,
  resolveInstrumentSpec,
  targetFromRiskReward,
  type FxRateProvider,
  type ForexInstrumentSpec,
  type ForexInstrumentSpecInput,
  type StaticRateInput,
  createStaticRateProvider,
} from "@/lib/forex";

// ─── Rate data (explicit interface — the ONLY rates the engine may use) ─────

export const REFERENCE_RATES_AS_OF = "2026-11-24T00:00:00.000Z";

const REFERENCE_RATES: readonly StaticRateInput[] = [
  {
    from: "EUR",
    to: "USD",
    rate: "1.0850",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
  {
    from: "GBP",
    to: "USD",
    rate: "1.2700",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
  {
    from: "USD",
    to: "JPY",
    rate: "150.000",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
  {
    from: "AUD",
    to: "USD",
    rate: "0.6550",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
  {
    from: "USD",
    to: "CAD",
    rate: "1.3600",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
  {
    from: "USD",
    to: "CHF",
    rate: "0.8800",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
  {
    from: "USD",
    to: "NZD",
    rate: "0.6100",
    source: "STATIC_REFERENCE",
    estimated: true,
    asOf: REFERENCE_RATES_AS_OF,
  },
];

/** The provider every calculator call uses (deterministic, injectable in tests). */
export function buildReferenceRateProvider(): FxRateProvider {
  return createStaticRateProvider(REFERENCE_RATES);
}

// ─── Input schemas (system boundary) ─────────────────────────────────────────

const priceField = z
  .union([z.number(), z.string()])
  .refine((v) => Number.isFinite(Number(v)) && Number(v) > 0, "Must be a positive finite number");

const moneyField = z
  .union([z.number(), z.string()])
  .refine((v) => Number.isFinite(Number(v)), "Must be a finite number");

export const forexCalculatorRequestSchema = z.discriminatedUnion("calculator", [
  z.object({
    calculator: z.literal("pip"),
    symbol: z.string().min(2).max(30),
    entryPrice: priceField,
    exitPrice: priceField,
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
  z.object({
    calculator: z.literal("pip-value"),
    symbol: z.string().min(2).max(30),
    volumeLots: priceField,
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
  z.object({
    calculator: z.literal("position-size"),
    symbol: z.string().min(2).max(30),
    basis: z.enum(["BALANCE", "EQUITY"]),
    basisValue: priceField.optional(),
    riskPercentage: moneyField.optional(),
    fixedCashRisk: moneyField.optional(),
    entryPrice: priceField,
    stopLossPrice: priceField,
    estimatedCostsPerLot: moneyField.optional(),
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
  z.object({
    calculator: z.literal("sl-tp"),
    symbol: z.string().min(2).max(30),
    direction: z.enum(["LONG", "SHORT"]),
    entryPrice: priceField,
    stopLoss: priceField.optional(),
    takeProfit: priceField.optional(),
    volumeLots: priceField.optional(),
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
  z.object({
    calculator: z.literal("risk-reward"),
    symbol: z.string().min(2).max(30),
    direction: z.enum(["LONG", "SHORT"]),
    entryPrice: priceField,
    stopLossPrice: priceField,
    /** Requested reward:risk multiple (e.g. 2 = 2R target). */
    riskReward: priceField,
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
  z.object({
    calculator: z.literal("margin"),
    symbol: z.string().min(2).max(30),
    direction: z.enum(["LONG", "SHORT"]),
    volume: priceField,
    price: priceField,
    leverage: z.union([z.number(), z.string()]).optional(),
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
  z.object({
    calculator: z.literal("pnl"),
    symbol: z.string().min(2).max(30),
    direction: z.enum(["LONG", "SHORT"]),
    entryPrice: priceField,
    exitPrice: priceField,
    volume: priceField,
    pnlType: z.enum(["REALIZED", "UNREALIZED"]),
    commission: moneyField.optional(),
    swap: moneyField.optional(),
    otherFees: moneyField.optional(),
    tradingAccountId: z.string().min(1).optional(),
    accountCurrency: z.string().min(2).max(10).optional(),
  }),
]);

export type ForexCalculatorRequest = z.infer<typeof forexCalculatorRequestSchema>;

// ─── Context resolution ──────────────────────────────────────────────────────

export interface CalculatorContext {
  accountCurrency: string;
  accountName: string | null;
  market: string | null;
  spec: ForexInstrumentSpec;
  specWarnings: string[];
  provider: FxRateProvider;
}

export type ContextResult =
  { ok: true; ctx: CalculatorContext } | { ok: false; errors: { code: string; message: string }[] };

/**
 * Resolve everything the engines need. `tradingAccountId` is ownership-checked;
 * no id → defaults: USD account currency, generic specs.
 */
export async function resolveCalculatorContext(
  userId: string,
  symbol: string,
  tradingAccountId?: string,
  accountCurrencyOverride?: string,
): Promise<ContextResult> {
  const errors: { code: string; message: string }[] = [];

  let accountCurrency = accountCurrencyOverride?.toUpperCase();
  let accountName: string | null = null;
  let market: string | null = null;
  let brokerName: string | null = null;

  if (tradingAccountId) {
    const account = await db.tradingAccount.findFirst({
      where: { id: tradingAccountId, userId }, // ownership scope — never trust the id alone
      select: { name: true, currency: true, marginCurrency: true, market: true, broker: true },
    });
    if (!account) {
      return {
        ok: false,
        errors: [
          { code: "ACCOUNT_NOT_FOUND", message: "Trading account not found for this user." },
        ],
      };
    }
    accountName = account.name;
    market = account.market;
    brokerName = account.broker ?? null;
    if (!accountCurrency) {
      accountCurrency = (account.marginCurrency ?? account.currency).toUpperCase();
    }
  }
  if (!accountCurrency) accountCurrency = "USD";

  // Spec: built-in default → DB Instrument row (broker data) overrides.
  const builtin = DEFAULT_FOREX_INSTRUMENTS.find(
    (s) => s.symbol.toUpperCase() === symbol.toUpperCase(),
  );
  const dbInstrument = await db.instrument.findUnique({ where: { symbol: symbol.toUpperCase() } });
  let specInput: ForexInstrumentSpecInput | null = null;
  if (builtin) {
    specInput = { ...builtin };
  }
  if (dbInstrument?.contractSize != null) {
    specInput = {
      ...(specInput ?? {
        symbol: dbInstrument.symbol,
        displayName: dbInstrument.symbol,
        base: dbInstrument.base,
        quote: dbInstrument.quote,
      }),
      pipSize: dbInstrument.pipSize,
      pipetteSize: dbInstrument.pipSize / 10,
      tickSize: Math.pow(10, -(dbInstrument.digits ?? 5)),
      pricePrecision: dbInstrument.digits ?? 5,
      contractSize: dbInstrument.contractSize,
      volumeMin: dbInstrument.volumeMin ?? undefined,
      volumeMax: dbInstrument.volumeMax ?? undefined,
      volumeStep: dbInstrument.volumeStep ?? undefined,
      commissionPerLot: dbInstrument.commissionPerLot ?? null,
      swapLong: dbInstrument.swapLong ?? null,
      swapShort: dbInstrument.swapShort ?? null,
      source: "DB_INSTRUMENT",
      brokerName: brokerName,
      updatedAt: dbInstrument.updatedAt.toISOString(),
    };
  }
  if (!specInput) {
    return {
      ok: false,
      errors: [
        {
          code: "UNKNOWN_SYMBOL",
          message: `No built-in or DB instrument specification for "${symbol}" — refusing to invent precision.`,
        },
      ],
    };
  }

  const resolved = resolveInstrumentSpec(specInput);
  if (!resolved.ok) {
    return {
      ok: false,
      errors: resolved.errors.map((e) => ({ code: e.code, message: e.message })),
    };
  }
  const specWarnings: string[] = resolved.warnings.map((w) => w.message);

  return {
    ok: true,
    ctx: {
      accountCurrency,
      accountName,
      market,
      spec: resolved.spec,
      specWarnings,
      provider: buildReferenceRateProvider(),
    },
  };
}

// ─── Dispatcher ──────────────────────────────────────────────────────────────

export type ForexCalculatorResponse =
  | { ok: true; calculator: string; result: unknown; meta: CalculatorMeta }
  | { ok: false; calculator: string; errors: { code: string; message: string }[] };

export interface CalculatorMeta {
  symbol: string;
  displayName: string;
  quoteCurrency: string;
  accountCurrency: string;
  accountName: string | null;
  spec: ForexInstrumentSpec;
  specWarnings: string[];
  rateNotice: string;
}

/** Run one calculator. All arithmetic happens in the pure engines. */
export async function runForexCalculator(
  userId: string,
  request: ForexCalculatorRequest,
): Promise<ForexCalculatorResponse> {
  const ctxResult = await resolveCalculatorContext(
    userId,
    request.symbol,
    request.tradingAccountId,
    "accountCurrency" in request ? request.accountCurrency : undefined,
  );
  if (!ctxResult.ok) {
    return { ok: false, calculator: request.calculator, errors: ctxResult.errors };
  }
  const { spec, provider, accountCurrency } = ctxResult.ctx;

  const meta: CalculatorMeta = {
    symbol: spec.symbol,
    displayName: spec.displayName,
    quoteCurrency: spec.quote,
    accountCurrency,
    accountName: ctxResult.ctx.accountName,
    spec,
    specWarnings: ctxResult.ctx.specWarnings,
    rateNotice: `Reference rates as of ${REFERENCE_RATES_AS_OF} (estimated — configure a live source for exact values).`,
  };

  switch (request.calculator) {
    case "pip": {
      const entry = Number(request.entryPrice);
      const exit = Number(request.exitPrice);
      const distance = pipDistance(entry, exit, spec);
      const direction = exit >= entry ? "LONG" : "SHORT";
      const result = {
        pips: distance,
        pipettes: distance.times(10),
        priceDistance: Math.abs(exit - entry),
        pipSize: spec.pipSize,
        favorableDirection: direction,
      };
      return { ok: true, calculator: "pip", result, meta };
    }
    case "pip-value": {
      const result = calculatePipValue(Number(request.volumeLots), spec, accountCurrency, provider);
      return { ok: true, calculator: "pip-value", result, meta };
    }
    case "position-size": {
      const basisValue = request.basisValue !== undefined ? Number(request.basisValue) : undefined; // engine rejects a missing basis — no silent account peek
      const result = calculatePositionSize({
        symbol: spec.symbol,
        spec,
        basis: request.basis,
        basisValue: basisValue ?? 0,
        riskPercentage:
          request.riskPercentage !== undefined ? Number(request.riskPercentage) : undefined,
        fixedCashRisk:
          request.fixedCashRisk !== undefined ? Number(request.fixedCashRisk) : undefined,
        entryPrice: Number(request.entryPrice),
        stopLossPrice: Number(request.stopLossPrice),
        estimatedCostsPerLot:
          request.estimatedCostsPerLot !== undefined ? Number(request.estimatedCostsPerLot) : null,
        accountCurrency,
        rateProvider: provider,
      });
      return { ok: true, calculator: "position-size", result, meta };
    }
    case "sl-tp": {
      const result = evaluateSlTp({
        direction: request.direction,
        entryPrice: Number(request.entryPrice),
        stopLoss: request.stopLoss !== undefined ? Number(request.stopLoss) : null,
        takeProfit: request.takeProfit !== undefined ? Number(request.takeProfit) : null,
        spec,
        volumeLots: request.volumeLots !== undefined ? Number(request.volumeLots) : undefined,
        accountCurrency,
        rateProvider: provider,
      });
      return { ok: true, calculator: "sl-tp", result, meta };
    }
    case "risk-reward": {
      const result = targetFromRiskReward(
        request.direction,
        Number(request.entryPrice),
        Number(request.stopLossPrice),
        Number(request.riskReward),
        spec,
      );
      return { ok: true, calculator: "risk-reward", result, meta };
    }
    case "margin": {
      const result = estimateMargin({
        symbol: spec.symbol,
        direction: request.direction,
        volume: Number(request.volume),
        price: Number(request.price),
        spec,
        leverage: request.leverage !== undefined ? Number(request.leverage) : null,
        accountCurrency,
        rateProvider: provider,
      });
      return { ok: true, calculator: "margin", result, meta };
    }
    case "pnl": {
      const result = calculateForexPnl({
        direction: request.direction,
        entryPrice: Number(request.entryPrice),
        exitPrice: Number(request.exitPrice),
        volume: Number(request.volume),
        spec,
        pnlType: request.pnlType,
        commission: request.commission !== undefined ? Number(request.commission) : 0,
        swap: request.swap !== undefined ? Number(request.swap) : 0,
        otherFees: request.otherFees !== undefined ? Number(request.otherFees) : 0,
        accountCurrency,
        rateProvider: provider,
      });
      return { ok: true, calculator: "pnl", result, meta };
    }
    default: {
      // Exhaustiveness guard — a new calculator literal must be handled above.
      const _never: never = request;
      void _never;
      return {
        ok: false,
        calculator: "unknown",
        errors: [{ code: "UNKNOWN_CALCULATOR", message: "Unknown calculator type." }],
      };
    }
  }
}

/** List the built-in instruments for UI pickers (spec summary only). */
export function listBuiltInForexInstruments(): {
  symbol: string;
  displayName: string;
  base: string;
  quote: string;
  assetClass: string;
  pipSize: number;
  contractSize: number;
}[] {
  return DEFAULT_FOREX_INSTRUMENTS.map((s) => ({
    symbol: String(s.symbol),
    displayName: String(s.displayName),
    base: String(s.base),
    quote: String(s.quote),
    assetClass: String(s.assetClass),
    pipSize: Number(s.pipSize),
    contractSize: Number(s.contractSize),
  }));
}

/** Convert helper for pages that need a bare conversion with provenance. */
export function convertWithProvenance(
  amount: number | string,
  from: string,
  to: string,
  provider: FxRateProvider = buildReferenceRateProvider(),
) {
  return convertCurrency(amount, from, to, provider);
}
