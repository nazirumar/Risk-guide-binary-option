"use client";

/**
 * Phase 3 — Forex calculators UI.
 *
 * Pure orchestration: every number is computed by the server-side forex
 * engines via POST /api/forex/calculate. The client formats and displays —
 * it never does financial arithmetic itself (decimal-safe by construction).
 *
 * Disclosures shown in the UI (spec §11):
 *   - warnings from the engines (estimated rates, stale rates, min-lot
 *     rejection, theoretical reward, tiny stop…)
 *   - the static-reference rate notice
 *   - spec provenance (source + updatedAt) for the selected instrument
 *   - NO live market prices anywhere.
 */
import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type CalculatorsClientProps = {
  instruments: {
    symbol: string;
    displayName: string;
    base: string;
    quote: string;
    assetClass: string;
    pipSize: number;
    contractSize: number;
  }[];
  accounts: {
    id: string;
    name: string;
    currency: string;
    market: string | null;
    balance: number;
    equity: number | null;
  }[];
  activeAccountId: string | null;
};

type ApiError = { code: string; message: string };
type ApiWarning = { code: string; message: string };

type ApiMeta = {
  symbol: string;
  displayName: string;
  quoteCurrency: string;
  accountCurrency: string;
  accountName: string | null;
  spec: {
    pricePrecision: number;
    source: string;
    updatedAt: string;
    pipSize: number;
    contractSize: number;
    volumeMin: number;
    volumeMax: number;
    volumeStep: number;
  };
  specWarnings: string[];
  rateNotice: string;
};

type ApiResponse =
  | { ok: true; calculator: string; result: Record<string, unknown>; meta: ApiMeta }
  | { ok: false; calculator: string | null; errors: ApiError[] };

const TABS = [
  "pip",
  "pip-value",
  "position-size",
  "sl-tp",
  "risk-reward",
  "margin",
  "pnl",
] as const;
type TabKey = (typeof TABS)[number];

const TAB_LABELS: Record<TabKey, string> = {
  pip: "Pip",
  "pip-value": "Pip Value",
  "position-size": "Position Size",
  "sl-tp": "SL / TP",
  "risk-reward": "Risk : Reward",
  margin: "Margin",
  pnl: "P&L",
};

/** Decimal-safe display: API Decimals arrive as strings; format with fixed digits. */
function fmt(value: unknown, digits = 2): string {
  if (value === null || value === undefined) return "—";
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ResultRow({
  label,
  value,
  emphasis,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <div className={`flex items-center justify-between gap-4 py-1.5 ${emphasis ? "border-t" : ""}`}>
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className={`text-sm font-medium tabular-nums ${emphasis ? "text-base" : ""}`}>
        {value}
      </span>
    </div>
  );
}

function Banner({ kind, items }: { kind: "error" | "warning" | "notice"; items: string[] }) {
  if (items.length === 0) return null;
  const styles =
    kind === "error"
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : kind === "warning"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
        : "border-border bg-muted text-muted-foreground";
  return (
    <div className={`rounded-md border p-3 text-xs space-y-1 ${styles}`}>
      {items.map((m, i) => (
        <p key={i}>{m}</p>
      ))}
    </div>
  );
}

const inputCls = "h-9";

export function ForexCalculatorsClient({
  instruments,
  accounts,
  activeAccountId,
}: CalculatorsClientProps) {
  const [tab, setTab] = useState<TabKey>("position-size");
  const [symbol, setSymbol] = useState(instruments[0]?.symbol ?? "EURUSD");
  const [accountId, setAccountId] = useState<string>(activeAccountId ?? "");
  const [direction, setDirection] = useState<"LONG" | "SHORT">("LONG");
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<ApiResponse | null>(null);

  const account = useMemo(
    () => accounts.find((a) => a.id === accountId) ?? null,
    [accountId, accounts],
  );
  const instrument = useMemo(
    () => instruments.find((i) => i.symbol === symbol) ?? instruments[0],
    [instruments, symbol],
  );

  // Per-calculator inputs (kept minimal; defaults mirror the docs' examples).
  const [entry, setEntry] = useState("1.08500");
  const [exit, setExit] = useState("1.08600");
  const [volume, setVolume] = useState("1");
  const [basis, setBasis] = useState<"BALANCE" | "EQUITY">("BALANCE");
  const [basisValue, setBasisValue] = useState<string>(String(account?.balance ?? 10000));
  const [riskPct, setRiskPct] = useState("1");
  const [fixedCash, setFixedCash] = useState("");
  const [stopLoss, setStopLoss] = useState("1.08300");
  const [takeProfit, setTakeProfit] = useState("1.09100");
  const [costsPerLot, setCostsPerLot] = useState("");
  const [riskReward, setRiskReward] = useState("2");
  const [leverage, setLeverage] = useState("100");
  const [price, setPrice] = useState("1.08500");
  const [commission, setCommission] = useState("7");
  const [swap, setSwap] = useState("0");
  const [otherFees, setOtherFees] = useState("0");
  const [pnlType, setPnlType] = useState<"REALIZED" | "UNREALIZED">("REALIZED");

  async function calculate(calculator: TabKey, overrides: Record<string, unknown> = {}) {
    setLoading(true);
    setResponse(null);
    try {
      const payload: Record<string, unknown> = {
        calculator,
        symbol,
        entryPrice: Number(entry),
        ...overrides,
      };
      if (accountId) payload.tradingAccountId = accountId;
      const res = await fetch("/api/forex/calculate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as ApiResponse;
      setResponse(json);
    } catch {
      setResponse({
        ok: false,
        calculator,
        errors: [{ code: "NETWORK", message: "Request failed — is the server reachable?" }],
      });
    } finally {
      setLoading(false);
    }
  }

  function pickAccount(id: string) {
    setAccountId(id);
    const acc = accounts.find((a) => a.id === id);
    if (acc && tab === "position-size")
      setBasisValue(String(basis === "BALANCE" ? acc.balance : (acc.equity ?? acc.balance)));
  }

  function pickBasis(b: "BALANCE" | "EQUITY") {
    setBasis(b);
    if (account)
      setBasisValue(
        String(b === "BALANCE" ? account.balance : (account.equity ?? account.balance)),
      );
  }

  return (
    <div className="space-y-4">
      {/* Context bar */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Instrument">
          <select
            className={inputCls + " w-full rounded-md border bg-background px-3 text-sm"}
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
          >
            {instruments.map((i) => (
              <option key={i.symbol} value={i.symbol}>
                {i.symbol} · {i.displayName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Trading account (sets the account currency)">
          <select
            className={inputCls + " w-full rounded-md border bg-background px-3 text-sm"}
            value={accountId}
            onChange={(e) => pickAccount(e.target.value)}
          >
            <option value="">None — USD</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.currency}
                {a.market === "FOREX" ? " · forex" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Direction">
          <div className="flex gap-2">
            {(["LONG", "SHORT"] as const).map((d) => (
              <Button
                key={d}
                type="button"
                variant={direction === d ? "default" : "outline"}
                className="flex-1"
                onClick={() => setDirection(d)}
              >
                {d === "LONG" ? "BUY" : "SELL"}
              </Button>
            ))}
          </div>
        </Field>
      </div>

      {instrument ? (
        <p className="text-xs text-muted-foreground">
          {instrument.symbol}: pip {instrument.pipSize}, contract {fmt(instrument.contractSize, 0)}{" "}
          {instrument.base} per lot · quote currency {instrument.quote} · specs built-in defaults
          (broker-accurate overrides apply when the instrument carries DB data).
        </p>
      ) : null}

      <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)}>
        <TabsList className="flex h-auto flex-wrap gap-1">
          {TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {TAB_LABELS[t]}
            </TabsTrigger>
          ))}
        </TabsList>

        {/* ── Pip ─────────────────────────────────────────────────────── */}
        <TabsContent value="pip" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Pip & pipette distance</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Entry">
                  <Input
                    className={inputCls}
                    value={entry}
                    onChange={(e) => setEntry(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Exit / current">
                  <Input
                    className={inputCls}
                    value={exit}
                    onChange={(e) => setExit(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <div className="flex items-end">
                  <Button className="w-full" disabled={loading} onClick={() => calculate("pip")}>
                    {loading ? "…" : "Calculate"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) => [
                  <ResultRow key="1" label="Distance (pips)" value={fmt(r.pips, 1)} emphasis />,
                  <ResultRow key="2" label="Distance (pipettes)" value={fmt(r.pipettes, 0)} />,
                  <ResultRow key="3" label="Price distance" value={fmt(r.priceDistance, 5)} />,
                  <ResultRow
                    key="4"
                    label="Favorable for"
                    value={
                      r.favorableDirection === "LONG"
                        ? "BUY (long) positions"
                        : "SELL (short) positions"
                    }
                  />,
                ]}
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Pip value ───────────────────────────────────────────────── */}
        <TabsContent value="pip-value" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Pip value in your account currency</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Volume (lots)" hint="0.01 = micro lot">
                  <Input
                    className={inputCls}
                    value={volume}
                    onChange={(e) => setVolume(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    disabled={loading}
                    onClick={() => calculate("pip-value", { volumeLots: Number(volume) })}
                  >
                    {loading ? "…" : "Calculate"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) => [
                  r.available ? (
                    <div key="ok" className="space-y-1">
                      <ResultRow
                        label={`Pip value for ${fmt(volume, 2)} lots (${r.accountCurrency})`}
                        value={fmt(r.pipValue, 2)}
                        emphasis
                      />
                      <ResultRow label="Per standard lot (1.0)" value={fmt(r.perStandardLot, 2)} />
                      <ResultRow label="Per mini lot (0.1)" value={fmt(r.perMiniLot, 2)} />
                      <ResultRow label="Per micro lot (0.01)" value={fmt(r.perMicroLot, 2)} />
                      <ResultRow
                        label={`Per lot in quote currency (${r.quoteCurrency})`}
                        value={fmt(r.pipValuePerLotQuote, 2)}
                      />
                      <ResultRow
                        label="Conversion path"
                        value={String(r.conversion?.path?.join(" → ") ?? "—")}
                      />
                      <ResultRow label="Rate applied" value={fmt(r.conversion?.rate, 6)} />
                    </div>
                  ) : (
                    <Banner
                      key="na"
                      kind="error"
                      items={[`Pip value unavailable (${r.code}): ${r.message}`]}
                    />
                  ),
                ]}
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Position size ───────────────────────────────────────────── */}
        <TabsContent value="position-size" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Position sizing — never exceeds your risk budget
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Field label="Risk basis">
                  <select
                    className={inputCls + " w-full rounded-md border bg-background px-3 text-sm"}
                    value={basis}
                    onChange={(e) => pickBasis(e.target.value as "BALANCE" | "EQUITY")}
                  >
                    <option value="BALANCE">Balance</option>
                    <option value="EQUITY">Equity</option>
                  </select>
                </Field>
                <Field label={basis === "BALANCE" ? "Account balance" : "Account equity"}>
                  <Input
                    className={inputCls}
                    value={basisValue}
                    onChange={(e) => setBasisValue(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Risk % (mode A)">
                  <Input
                    className={inputCls}
                    value={riskPct}
                    onChange={(e) => setRiskPct(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Fixed cash risk (mode B)" hint="Overrides risk % when set">
                  <Input
                    className={inputCls}
                    value={fixedCash}
                    onChange={(e) => setFixedCash(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Entry">
                  <Input
                    className={inputCls}
                    value={entry}
                    onChange={(e) => setEntry(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Stop loss">
                  <Input
                    className={inputCls}
                    value={stopLoss}
                    onChange={(e) => setStopLoss(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field
                  label="Est. costs per lot (round turn)"
                  hint="Leave blank to use the default round-turn commission."
                >
                  <Input
                    className={inputCls}
                    value={costsPerLot}
                    onChange={(e) => setCostsPerLot(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    disabled={loading}
                    onClick={() =>
                      calculate("position-size", {
                        basis,
                        basisValue: Number(basisValue),
                        riskPercentage: fixedCash.trim() === "" ? Number(riskPct) : undefined,
                        fixedCashRisk: fixedCash.trim() === "" ? undefined : Number(fixedCash),
                        stopLossPrice: Number(stopLoss),
                        estimatedCostsPerLot:
                          costsPerLot.trim() === "" ? undefined : Number(costsPerLot),
                      })
                    }
                  >
                    {loading ? "…" : "Calculate"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) =>
                  r.ok ? (
                    <div className="space-y-1">
                      <ResultRow
                        label="Intended cash risk (budget)"
                        value={`${fmt(r.intendedRiskAmount)} ${meta.accountCurrency}`}
                        emphasis
                      />
                      <ResultRow
                        label="Stop distance"
                        value={`${fmt(r.stopLossDistancePips, 1)} pips`}
                      />
                      <ResultRow
                        label={`Pip value per lot (${meta.accountCurrency})`}
                        value={fmt(r.pipValuePerLot)}
                      />
                      <ResultRow label="Est. costs per lot" value={fmt(r.estimatedCostsPerLot)} />
                      <ResultRow label="Theoretical lots" value={fmt(r.theoreticalLots, 3)} />
                      <ResultRow
                        label="Broker-normalized lots (floored to step)"
                        value={fmt(r.normalizedLots, 2)}
                        emphasis
                      />
                      <ResultRow
                        label="Estimated ACTUAL cash risk"
                        value={`${fmt(r.estimatedActualRisk)} ${meta.accountCurrency}`}
                      />
                      <ResultRow
                        label="Estimated actual risk %"
                        value={`${fmt(r.estimatedActualRiskPercentage, 3)} %`}
                      />
                      <ResultRow label="Remaining risk budget" value={fmt(r.remainingRiskBudget)} />
                      <ResultRow
                        label="Conversion path"
                        value={String(r.conversionPath?.join(" → ") ?? "—")}
                      />
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Banner
                        kind="error"
                        items={r.errors.map(
                          (e) =>
                            `${e.code}: ${e.message}${
                              e.details
                                ? ` — ${Object.entries(e.details)
                                    .map(([k, v]) => `${k}=${v}`)
                                    .join(", ")}`
                                : ""
                            }`,
                        )}
                      />
                      {r.errors.some((e) => e.code === "MIN_LOT_EXCEEDS_RISK") ? (
                        <p className="text-xs text-muted-foreground">
                          The trade was rejected, not resized: raising volume to the broker minimum
                          would break your risk budget. Increase the stop distance, reduce the
                          pair&apos;s pip value (different instrument), or raise the budget
                          consciously.
                        </p>
                      ) : null}
                    </div>
                  )
                }
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── SL/TP ───────────────────────────────────────────────────── */}
        <TabsContent value="sl-tp" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Stop-loss / take-profit evaluation ({direction === "LONG" ? "BUY" : "SELL"})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Entry">
                  <Input
                    className={inputCls}
                    value={entry}
                    onChange={(e) => setEntry(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Stop loss">
                  <Input
                    className={inputCls}
                    value={stopLoss}
                    onChange={(e) => setStopLoss(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Take profit">
                  <Input
                    className={inputCls}
                    value={takeProfit}
                    onChange={(e) => setTakeProfit(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Volume (lots)">
                  <Input
                    className={inputCls}
                    value={volume}
                    onChange={(e) => setVolume(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    disabled={loading}
                    onClick={() =>
                      calculate("sl-tp", {
                        direction,
                        stopLoss: Number(stopLoss),
                        takeProfit: Number(takeProfit),
                        volumeLots: Number(volume),
                      })
                    }
                  >
                    {loading ? "…" : "Evaluate"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) =>
                  r.ok ? (
                    <div className="space-y-1">
                      <ResultRow
                        label="Stop-loss side valid"
                        value={r.stopLossDistance ? "✓ (direction-aware check passed)" : "—"}
                      />
                      {r.stopLossDistance ? (
                        <ResultRow
                          label="SL distance"
                          value={`${fmt(r.stopLossDistance.pips, 1)} pips (${fmt(r.stopLossDistance.price, 5)})`}
                        />
                      ) : null}
                      <ResultRow
                        label="Take-profit side valid"
                        value={r.takeProfitDistance ? "✓ (direction-aware check passed)" : "—"}
                      />
                      {r.takeProfitDistance ? (
                        <ResultRow
                          label="TP distance"
                          value={`${fmt(r.takeProfitDistance.pips, 1)} pips (${fmt(r.takeProfitDistance.price, 5)})`}
                        />
                      ) : null}
                      {r.riskRewardRatio ? (
                        <ResultRow
                          label="Risk : reward"
                          value={`1 : ${fmt(r.riskRewardRatio, 2)}`}
                          emphasis
                        />
                      ) : null}
                      {r.riskAtStopQuote ? (
                        <ResultRow
                          label={`Risk at stop (${r.quoteCurrency})`}
                          value={fmt(r.riskAtStopQuote)}
                        />
                      ) : null}
                      {r.rewardAtTargetQuote ? (
                        <ResultRow
                          label={`Reward at target (${r.quoteCurrency}) — THEORETICAL`}
                          value={fmt(r.rewardAtTargetQuote)}
                        />
                      ) : null}
                      {r.riskAtStopAccount ? (
                        <ResultRow
                          label={`Risk at stop (${r.riskAtStopAccount.currency})`}
                          value={fmt(r.riskAtStopAccount.amount)}
                        />
                      ) : null}
                      {r.rewardAtTargetAccount ? (
                        <ResultRow
                          label={`Reward at target (${r.rewardAtTargetAccount.currency})`}
                          value={fmt(r.rewardAtTargetAccount.amount)}
                        />
                      ) : null}
                    </div>
                  ) : (
                    <Banner kind="error" items={r.errors.map((e) => `${e.code}: ${e.message}`)} />
                  )
                }
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Risk : Reward target ────────────────────────────────────── */}
        <TabsContent value="risk-reward" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Target price from a requested R:R ({direction === "LONG" ? "BUY" : "SELL"})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Entry">
                  <Input
                    className={inputCls}
                    value={entry}
                    onChange={(e) => setEntry(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Stop loss">
                  <Input
                    className={inputCls}
                    value={stopLoss}
                    onChange={(e) => setStopLoss(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Requested R:R" hint="2 = reward twice the risk">
                  <Input
                    className={inputCls}
                    value={riskReward}
                    onChange={(e) => setRiskReward(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    disabled={loading}
                    onClick={() =>
                      calculate("risk-reward", {
                        direction,
                        stopLossPrice: Number(stopLoss),
                        riskReward: Number(riskReward),
                      })
                    }
                  >
                    {loading ? "…" : "Compute target"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) =>
                  r.ok ? (
                    <div className="space-y-1">
                      <ResultRow
                        label="Take-profit price (tick-snapped)"
                        value={fmt(r.takeProfit, meta.spec.pricePrecision)}
                        emphasis
                      />
                      <ResultRow
                        label="Pre-snap price"
                        value={fmt(r.takeProfitUnsnapped, meta.spec.pricePrecision)}
                      />
                      <ResultRow label="Snap moved the price" value={r.snapped ? "yes" : "no"} />
                      <ResultRow label="Reward distance" value={`${fmt(r.rewardPips, 1)} pips`} />
                      <ResultRow
                        label="Achieved R:R after snapping"
                        value={fmt(r.achievedRiskReward, 3)}
                      />
                      <p className="pt-1 text-xs text-muted-foreground">
                        The target is a computed intention — not a guaranteed profit.
                      </p>
                    </div>
                  ) : (
                    <Banner kind="error" items={r.errors.map((e) => `${e.code}: ${e.message}`)} />
                  )
                }
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Margin ──────────────────────────────────────────────────── */}
        <TabsContent value="margin" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Margin estimator</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Volume (lots)">
                  <Input
                    className={inputCls}
                    value={volume}
                    onChange={(e) => setVolume(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Entry / current price">
                  <Input
                    className={inputCls}
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Leverage" hint="e.g. 100 = 1:100">
                  <Input
                    className={inputCls}
                    value={leverage}
                    onChange={(e) => setLeverage(e.target.value)}
                    inputMode="numeric"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    disabled={loading}
                    onClick={() =>
                      calculate("margin", {
                        direction,
                        volume: Number(volume),
                        price: Number(price),
                        leverage: Number(leverage),
                      })
                    }
                  >
                    {loading ? "…" : "Estimate"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) =>
                  r.ok ? (
                    <div className="space-y-1">
                      <ResultRow
                        label="Notional exposure"
                        value={`${fmt(r.notionalQuote)} ${r.marginCurrency}`}
                        emphasis
                      />
                      <ResultRow
                        label={`Required margin (${r.marginCurrency})`}
                        value={fmt(r.marginQuote)}
                      />
                      <ResultRow
                        label="Leverage used"
                        value={`${fmt(r.leverageUsed, 0)}:1 (${r.leverageSource?.replace("_", " ").toLowerCase()})`}
                      />
                      {r.accountMargin ? (
                        <ResultRow
                          label={`≈ Margin in account currency (${r.accountMargin.currency})`}
                          value={fmt(r.accountMargin.amount)}
                          emphasis
                        />
                      ) : (
                        <ResultRow
                          label="Account-currency margin"
                          value={`unavailable — ${r.accountMarginUnavailable?.message ?? "no conversion"}`}
                        />
                      )}
                      <ResultRow
                        label="Approximate"
                        value={
                          r.isApproximate ? "yes — broker server computes the binding figure" : "no"
                        }
                      />
                      <Banner kind="notice" items={r.assumptions} />
                    </div>
                  ) : (
                    <Banner kind="error" items={r.errors.map((e) => `${e.code}: ${e.message}`)} />
                  )
                }
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── P&L ─────────────────────────────────────────────────────── */}
        <TabsContent value="pnl" className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                Forex P&L ({direction === "LONG" ? "BUY" : "SELL"})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Entry">
                  <Input
                    className={inputCls}
                    value={entry}
                    onChange={(e) => setEntry(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Exit / current">
                  <Input
                    className={inputCls}
                    value={exit}
                    onChange={(e) => setExit(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Volume (lots)">
                  <Input
                    className={inputCls}
                    value={volume}
                    onChange={(e) => setVolume(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="P&L kind">
                  <select
                    className={inputCls + " w-full rounded-md border bg-background px-3 text-sm"}
                    value={pnlType}
                    onChange={(e) => setPnlType(e.target.value as "REALIZED" | "UNREALIZED")}
                  >
                    <option value="REALIZED">Realized (closed)</option>
                    <option value="UNREALIZED">Unrealized (floating)</option>
                  </select>
                </Field>
                <Field label={`Commission (${account?.currency ?? "USD"})`}>
                  <Input
                    className={inputCls}
                    value={commission}
                    onChange={(e) => setCommission(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Swap (signed)">
                  <Input
                    className={inputCls}
                    value={swap}
                    onChange={(e) => setSwap(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Other fees">
                  <Input
                    className={inputCls}
                    value={otherFees}
                    onChange={(e) => setOtherFees(e.target.value)}
                    inputMode="decimal"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    className="w-full"
                    disabled={loading}
                    onClick={() =>
                      calculate("pnl", {
                        direction,
                        exitPrice: Number(exit),
                        volume: Number(volume),
                        pnlType,
                        commission: Number(commission || 0),
                        swap: Number(swap || 0),
                        otherFees: Number(otherFees || 0),
                      })
                    }
                  >
                    {loading ? "…" : "Calculate"}
                  </Button>
                </div>
              </div>
              <ResultPanel
                response={response}
                render={(r, meta) =>
                  r.ok ? (
                    <div className="space-y-1">
                      <ResultRow
                        label={
                          r.pnlType === "REALIZED"
                            ? "Realized P&L (net)"
                            : "Unrealized floating P&L (net)"
                        }
                        value={
                          r.netAccount !== null ? `${fmt(r.netAccount)} ${r.accountCurrency}` : "—"
                        }
                        emphasis
                      />
                      <ResultRow label="Pip movement" value={`${fmt(r.pipMovement, 1)} pips`} />
                      <ResultRow label="Price movement" value={fmt(r.priceMovement, 5)} />
                      <ResultRow
                        label={`Gross P&L (${r.quoteCurrency})`}
                        value={fmt(r.grossQuote)}
                      />
                      <ResultRow
                        label={`Gross P&L (${r.accountCurrency})`}
                        value={
                          r.grossAccount !== null
                            ? fmt(r.grossAccount)
                            : `unavailable — ${r.conversionUnavailable ?? ""}`
                        }
                      />
                      {r.conversion ? (
                        <ResultRow
                          label="Conversion"
                          value={`${r.conversion.path.join(" → ")} @ ${fmt(r.conversion.rate, 6)}`}
                        />
                      ) : null}
                      <ResultRow label="Commission" value={`− ${fmt(r.commission)}`} />
                      <ResultRow label="Swap (signed)" value={fmt(r.swap)} />
                      <ResultRow label="Other fees" value={`− ${fmt(r.otherFees)}`} />
                    </div>
                  ) : (
                    <Banner kind="error" items={r.errors.map((e) => `${e.code}: ${e.message}`)} />
                  )
                }
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─── Result panel ────────────────────────────────────────────────────────────

function ResultPanel({
  response,
  render,
}: {
  response: ApiResponse | null;
  // Engine results are deeply-structured JSON; the panel renders fields
  // loosely. Types live on the engine side — the UI only formats.
  render: (result: Record<string, any>, meta: ApiMeta) => React.ReactNode;
}) {
  if (!response) return null;
  if (!response.ok) {
    return (
      <div className="space-y-2">
        <Banner kind="error" items={response.errors.map((e) => `${e.code}: ${e.message}`)} />
      </div>
    );
  }
  const r = response.result as Record<string, any>;
  const meta = response.meta;
  const warnItems = Array.isArray(r.warnings)
    ? (r.warnings as ApiWarning[]).map((w) => w.message)
    : [];
  return (
    <div className="space-y-3">
      <Banner kind="warning" items={warnItems} />
      <div className="divide-y rounded-md border px-3">{render(r, meta)}</div>
      <Banner kind="notice" items={[meta.rateNotice, ...meta.specWarnings]} />
    </div>
  );
}
