"use client";

/**
 * Phase 7 — Forex Trade Planner workspace + dashboard (§3/§4/§5/§9/§14).
 *
 * The client holds NO trading math: every recalculation goes through
 * calculatePlanPreviewAction (debounced) and every risk approval through the
 * server-side validatePlanAction. Prices without MT5 data are MANUAL and
 * labelled as such; stale quotes are shown stale, never live. Multiple
 * targets scale ONE position (partial exits), never independent trades.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  checklistCompletionByCategory,
  SETUP_LABEL_SUGGESTIONS,
  type PlannerDirection,
} from "@/lib/forex-planner";
import type { PlannerCalcPreview } from "@/server/actions/forex-planner";
import {
  createTradePlanAction,
  updateTradePlanAction,
  validatePlanAction,
  activatePlanAction,
  confirmExecutionAction,
  markMissedPlanAction,
  cancelPlanAction,
  movePlanToDraftAction,
  reviewPlanAction,
  linkMt5PositionAction,
  unlinkMt5PositionAction,
  convertPlanToJournalAction,
  calculatePlanPreviewAction,
  getPlanDetailAction,
  type PlanDetailView,
} from "@/server/actions/forex-planner";
import { previewPlanNewsAction } from "@/server/actions/forex-calendar";
import { SetupIntelPanel } from "@/components/forex/SetupIntelPanel";

interface NewsPreview {
  ok: boolean;
  symbol?: string;
  relevance?: { known: boolean; currencies: string[]; rationale: string };
  decision?: {
    outcome: string;
    severity: string;
    blackoutStatus: string;
    recommendedAction: string;
    evaluatedAt: string;
    dataFreshness: {
      available: boolean;
      lastSuccessAt: string | null;
      ageHours: number | null;
      stale: boolean;
    };
    reasons: {
      code: string;
      severity: string;
      message: string;
      currency?: string;
      minutesDelta?: number;
    }[];
    relevantEvents: {
      id: string;
      eventName: string;
      currency: string;
      impact: string;
      status: string;
      scheduledAt: string;
    }[];
  };
}
import type {
  PlannerDashboard,
  ChecklistTemplateView,
  PlannerInstrumentView,
  PlanListItemView,
  PlannerQuoteView,
} from "@/server/lib/forex-planner";
import { ForexPlannerChecklistManager } from "./ForexPlannerChecklistManager";

// ─── prop shapes (mirror the server payload) ─────────────────────────────────

interface AccountView {
  id: string;
  name: string;
  broker: string;
  currency: string;
  balance: number;
  equity: number;
  leverage: number | null;
}

interface Props {
  accounts: AccountView[];
  initialAccountId: string | null;
  instruments: PlannerInstrumentView[];
  strategies: { id: string; name: string }[];
  initialDashboard: PlannerDashboard;
  templates: ChecklistTemplateView[];
}

const TP_SLOTS = [1, 2, 3] as const;

type Tab = "planner" | "dashboard" | "checklists";

interface TargetDraft {
  price: string;
  partial: string;
}

const emptyTarget = (): TargetDraft => ({ price: "", partial: "" });

// ─── component ───────────────────────────────────────────────────────────────

export function ForexPlannerClient({
  accounts,
  initialAccountId,
  instruments,
  strategies,
  initialDashboard,
  templates,
}: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("planner");
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  // Workspace inputs (§3).
  const [accountId, setAccountId] = useState<string>(initialAccountId ?? "");
  const [symbolInput, setSymbolInput] = useState("");
  const [direction, setDirection] = useState<PlannerDirection>("BUY");
  const [entry, setEntry] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [targets, setTargets] = useState<TargetDraft[]>([
    emptyTarget(),
    emptyTarget(),
    emptyTarget(),
  ]);
  const [volume, setVolume] = useState("");
  const [riskMode, setRiskMode] = useState<"PERCENT" | "FIXED">("PERCENT");
  const [riskPct, setRiskPct] = useState("1");
  const [fixedCash, setFixedCash] = useState("");
  const [riskBasis, setRiskBasis] = useState<"EQUITY" | "BALANCE">("EQUITY");
  const [strategyId, setStrategyId] = useState("");
  const [setupType, setSetupType] = useState("");
  const [setupLabel, setSetupLabel] = useState("");
  const [timeframe, setTimeframe] = useState("");
  const [session, setSession] = useState("");
  const [plannedEntryTime, setPlannedEntryTime] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [bias, setBias] = useState("");
  const [rationale, setRationale] = useState("");
  const [entryConfirmation, setEntryConfirmation] = useState("");
  const [liquidityTarget, setLiquidityTarget] = useState("");
  const [invalidation, setInvalidation] = useState("");
  const [notes, setNotes] = useState("");
  const [templateId, setTemplateId] = useState<string>(templates[0]?.id ?? "");
  const [checkedItems, setCheckedItems] = useState<string[]>([]);

  // Live data + server-computed previews.
  const [quote, setQuote] = useState<PlannerQuoteView | null>(null);
  const [preview, setPreview] = useState<PlannerCalcPreview | null>(null);
  const [newsPreview, setNewsPreview] = useState<NewsPreview | null>(null);
  const [detail, setDetail] = useState<PlanDetailView | null>(null);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  // Execution form (§12).
  const [execStatus, setExecStatus] = useState<"AS_PLANNED" | "MODIFIED" | "NOT_EXECUTED">(
    "AS_PLANNED",
  );
  const [execEntry, setExecEntry] = useState("");
  const [execVolume, setExecVolume] = useState("");
  const [execSpread, setExecSpread] = useState("");
  const [execNotes, setExecNotes] = useState("");

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const activeTemplate = templates.find((t) => t.id === templateId) ?? null;

  // ── quote fetch (§10) ──
  const symbolRef = useRef("");
  useEffect(() => {
    const sym = symbolInput
      .trim()
      .replace(/[\s/\-_.]/g, "")
      .toUpperCase();
    if (!sym) {
      setQuote(null);
      return;
    }
    const timer = setTimeout(async () => {
      symbolRef.current = sym;
      try {
        const res = await fetch(`/api/forex/planner/quote?symbol=${encodeURIComponent(sym)}`);
        const json = await res.json();
        if (symbolRef.current === sym) setQuote(json.quote ?? null);
      } catch {
        if (symbolRef.current === sym) setQuote(null);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [symbolInput]);

  // ── debounced server-side recalculation (§4 — no client math) ──
  useEffect(() => {
    if (!accountId || !symbolInput.trim() || !entry.trim()) {
      setPreview(null);
      return;
    }
    const timer = setTimeout(async () => {
      const res = await calculatePlanPreviewAction({
        tradingAccountId: accountId,
        symbol: symbolInput.trim(),
        direction,
        plannedEntry: entry,
        stopLoss: stopLoss || null,
        targets: targets
          .map((t, i) => ({
            level: i + 1,
            price: t.price,
            partialPercent: t.partial === "" ? null : Number(t.partial),
          }))
          .filter((t) => t.price !== "" && Number(t.price) > 0),
        plannedVolume: volume || null,
        riskBasis,
        riskPercentage: riskMode === "PERCENT" && riskPct !== "" ? Number(riskPct) : null,
        fixedCashRisk: riskMode === "FIXED" && fixedCash !== "" ? Number(fixedCash) : null,
      });
      setPreview(res.ok ? res.calc : null);
      if (!res.ok) setMessage(res.message);
    }, 500);
    return () => clearTimeout(timer);
  }, [
    accountId,
    symbolInput,
    direction,
    entry,
    stopLoss,
    targets,
    volume,
    riskMode,
    riskPct,
    fixedCash,
    riskBasis,
  ]);

  // ── news preview at the planned entry time (§9, debounced) ──
  useEffect(() => {
    if (!symbolInput.trim()) {
      setNewsPreview(null);
      return;
    }
    const timer = setTimeout(async () => {
      const res = await previewPlanNewsAction({
        symbol: symbolInput.trim(),
        plannedEntryTime: plannedEntryTime ? new Date(plannedEntryTime).toISOString() : null,
      });
      setNewsPreview(res.ok ? (res as NewsPreview) : null);
    }, 800);
    return () => clearTimeout(timer);
  }, [symbolInput, plannedEntryTime]);

  const assembleInput = useCallback(
    () => ({
      tradingAccountId: accountId,
      symbol: symbolInput.trim(),
      direction,
      plannedEntry: entry,
      stopLoss: stopLoss || null,
      targets: targets
        .map((t, i) => ({
          level: i + 1,
          price: t.price,
          partialPercent: t.partial === "" ? null : Number(t.partial),
        }))
        .filter((t) => t.price !== "" && Number(t.price) > 0),
      plannedVolume: volume || null,
      riskBasis,
      riskPercentage: riskMode === "PERCENT" && riskPct !== "" ? Number(riskPct) : null,
      fixedCashRisk: riskMode === "FIXED" && fixedCash !== "" ? Number(fixedCash) : null,
      strategyId: strategyId || null,
      setupType: setupType || null,
      setupLabel: setupLabel || null,
      timeframe: timeframe || null,
      session: session || null,
      plannedEntryTime: plannedEntryTime ? new Date(plannedEntryTime) : null,
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      marketBias: bias || null,
      setupRationale: rationale || null,
      entryConfirmation: entryConfirmation || null,
      liquidityTarget: liquidityTarget || null,
      invalidationCondition: invalidation || null,
      notes: notes || null,
      checklistTemplateId: templateId || null,
      checkedItemIds: checkedItems,
    }),
    [
      accountId,
      symbolInput,
      direction,
      entry,
      stopLoss,
      targets,
      volume,
      riskMode,
      riskPct,
      fixedCash,
      riskBasis,
      strategyId,
      setupType,
      setupLabel,
      timeframe,
      session,
      plannedEntryTime,
      expiresAt,
      bias,
      rationale,
      entryConfirmation,
      liquidityTarget,
      invalidation,
      notes,
      templateId,
      checkedItems,
    ],
  );

  const run = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    startTransition(async () => {
      const res = await fn();
      setMessage(res.message);
      if (res.ok) router.refresh();
    });

  const savePlan = () =>
    startTransition(async () => {
      const input = assembleInput();
      const res = editingPlanId
        ? await updateTradePlanAction(editingPlanId, input)
        : await createTradePlanAction(input);
      setMessage(res.message);
      if (res.ok) {
        setEditingPlanId(null);
        router.refresh();
        setTab("dashboard");
      }
    });

  const openPlan = (planId: string) =>
    startTransition(async () => {
      const res = await getPlanDetailAction(planId);
      if (res.ok) {
        setDetail(res.plan);
        setExecStatus(
          res.plan?.execution.executionStatus === "NOT_EXECUTED"
            ? "NOT_EXECUTED"
            : res.plan?.execution.executionStatus === "MODIFIED"
              ? "MODIFIED"
              : "AS_PLANNED",
        );
        setExecEntry(res.plan?.execution.actualEntry ?? "");
        setExecVolume(res.plan?.execution.actualVolume ?? "");
        setExecSpread(res.plan?.execution.executionSpread ?? "");
        setExecNotes("");
      }
    });

  const loadDraftForEdit = (plan: PlanListItemView) =>
    startTransition(async () => {
      const res = await getPlanDetailAction(plan.id);
      if (!res.ok || !res.plan) return;
      const p = res.plan;
      setEditingPlanId(p.id);
      setTab("planner");
      if (accounts.some((a) => a.id === p.tradingAccountId)) setAccountId(p.tradingAccountId);
      setSymbolInput(p.symbol);
      setDirection(p.direction === "SELL" ? "SELL" : "BUY");
      setEntry(p.plannedEntry);
      setStopLoss(p.stopLoss ?? "");
      setTargets(
        TP_SLOTS.map((lvl) => {
          const t = p.targets.find((x) => x.level === lvl);
          return { price: t?.price ?? "", partial: t?.partialPercent ?? "" };
        }),
      );
      setVolume(p.plannedVolume ?? "");
      const hasFixed = p.fixedCashRisk != null && p.fixedCashRisk !== "";
      setRiskMode(hasFixed ? "FIXED" : "PERCENT");
      if (hasFixed) setFixedCash(p.fixedCashRisk ?? "");
      else setRiskPct(p.riskPercentage ?? riskPct);
      setRiskBasis(p.riskBasis === "BALANCE" ? "BALANCE" : "EQUITY");
      setStrategyId(p.strategyId ?? "");
      setSetupType(p.setupType ?? "");
      setSetupLabel(p.setupLabel ?? "");
      setTimeframe(p.timeframe ?? "");
      setSession(p.session ?? "");
      setBias(p.notes.marketBias ?? "");
      setRationale(p.notes.setupRationale ?? "");
      setEntryConfirmation(p.notes.entryConfirmation ?? "");
      setLiquidityTarget(p.notes.liquidityTarget ?? "");
      setInvalidation(p.notes.invalidationCondition ?? "");
      setNotes(p.notes.notes ?? "");
      setCheckedItems(
        (p.checklistResults ?? []).filter((r) => r.checked).map((r) => r.itemId ?? ""),
      );
      setMessage("Draft loaded into the workspace — save to update it.");
    });

  const groupedChecklist = useMemo(() => {
    if (!activeTemplate) return [];
    const enabled = activeTemplate.items.filter((i) => i.enabled);
    const groups = new Map<string, typeof enabled>();
    for (const item of enabled) {
      const list = groups.get(item.category) ?? [];
      list.push(item);
      groups.set(item.category, list);
    }
    return [...groups.entries()];
  }, [activeTemplate]);

  const num = (v: string | null | undefined): number | null =>
    v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;

  // ─── render ─────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      {/* Tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg border border-border p-1 text-sm">
        {(
          [
            ["planner", "Planner"],
            ["dashboard", "Dashboard"],
            ["checklists", "Checklists"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            className={`min-h-9 flex-1 rounded-md px-3 font-medium ${tab === key ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {message && (
        <div
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm"
          role="status"
        >
          {message}
        </div>
      )}

      {/* ═══ PLANNER TAB ═══ */}
      {tab === "planner" && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Left: inputs */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Trade setup</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {/* Account */}
                <div className="space-y-1">
                  <Label htmlFor="pl-account">Account</Label>
                  <select
                    id="pl-account"
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                  >
                    <option value="">— select a FOREX account —</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.broker}) · {a.currency}
                      </option>
                    ))}
                  </select>
                  {account && (
                    <div className="grid grid-cols-2 gap-1 pt-1 text-xs text-muted-foreground sm:grid-cols-4">
                      <span>Balance {account.balance.toFixed(2)}</span>
                      <span>Equity {account.equity.toFixed(2)}</span>
                      <span>Leverage {account.leverage ?? "—"}:1</span>
                      <span>CCY {account.currency}</span>
                    </div>
                  )}
                </div>

                {/* Instrument + quote (§10) */}
                <div className="space-y-1">
                  <Label htmlFor="pl-symbol">Instrument</Label>
                  <Input
                    id="pl-symbol"
                    list="pl-symbol-list"
                    value={symbolInput}
                    onChange={(e) => setSymbolInput(e.target.value)}
                    placeholder="EURUSD"
                  />
                  <datalist id="pl-symbol-list">
                    {instruments.map((i) => (
                      <option key={i.symbol} value={i.symbol}>
                        {i.displayName}
                        {i.brokerSymbols.length ? ` · ${i.brokerSymbols.join(", ")}` : ""}
                      </option>
                    ))}
                  </datalist>
                  {quote && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                      <QuoteBadge source={quote.source} label={quote.freshness.label} />
                      <span>
                        bid {quote.bid ?? "—"} / ask {quote.ask ?? "—"}
                        {quote.spread != null && ` · spread ${quote.spread} pips`}
                      </span>
                      {quote.source === "LIVE_MT5" && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setEntry(String(quote.ask ?? ""))}
                          >
                            Use ask → entry
                          </Button>
                        </>
                      )}
                      {quote.manualHint && (
                        <span className="text-amber-600">{quote.manualHint}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Direction */}
                <div className="space-y-1">
                  <Label>Direction</Label>
                  <div className="flex gap-2">
                    {(["BUY", "SELL"] as PlannerDirection[]).map((d) => (
                      <button
                        key={d}
                        className={`flex-1 rounded-md border px-3 py-2 text-sm font-semibold ${
                          direction === d
                            ? d === "BUY"
                              ? "border-emerald-600 bg-emerald-600/10 text-emerald-700"
                              : "border-red-600 bg-red-600/10 text-red-700"
                            : "hover:bg-muted"
                        }`}
                        onClick={() => setDirection(d)}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Prices */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="pl-entry">Planned entry</Label>
                    <Input
                      id="pl-entry"
                      value={entry}
                      onChange={(e) => setEntry(e.target.value)}
                      inputMode="decimal"
                      placeholder="1.08500"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-sl">Stop-loss</Label>
                    <Input
                      id="pl-sl"
                      value={stopLoss}
                      onChange={(e) => setStopLoss(e.target.value)}
                      inputMode="decimal"
                      placeholder="1.08200"
                    />
                  </div>
                  {TP_SLOTS.map((lvl, i) => (
                    <div key={lvl} className="grid grid-cols-[1fr_88px] gap-2">
                      <div className="space-y-1">
                        <Label htmlFor={`pl-tp${lvl}`}>
                          TP{lvl} {i === 0 && "(optional)"}
                        </Label>
                        <Input
                          id={`pl-tp${lvl}`}
                          value={targets[i].price}
                          onChange={(e) =>
                            setTargets((ts) =>
                              ts.map((t, idx) => (idx === i ? { ...t, price: e.target.value } : t)),
                            )
                          }
                          inputMode="decimal"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`pl-tp${lvl}-pct`}>Share %</Label>
                        <Input
                          id={`pl-tp${lvl}-pct`}
                          value={targets[i].partial}
                          onChange={(e) =>
                            setTargets((ts) =>
                              ts.map((t, idx) =>
                                idx === i ? { ...t, partial: e.target.value } : t,
                              ),
                            )
                          }
                          inputMode="decimal"
                          placeholder="—"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Risk */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="pl-basis">Risk basis</Label>
                    <select
                      id="pl-basis"
                      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                      value={riskBasis}
                      onChange={(e) => setRiskBasis(e.target.value as "EQUITY" | "BALANCE")}
                    >
                      <option value="EQUITY">Equity</option>
                      <option value="BALANCE">Balance</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-riskmode">Risk mode</Label>
                    <select
                      id="pl-riskmode"
                      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                      value={riskMode}
                      onChange={(e) => setRiskMode(e.target.value as "PERCENT" | "FIXED")}
                    >
                      <option value="PERCENT">Percent of basis</option>
                      <option value="FIXED">Fixed cash</option>
                    </select>
                  </div>
                  {riskMode === "PERCENT" ? (
                    <div className="space-y-1">
                      <Label htmlFor="pl-riskpct">Risk %</Label>
                      <Input
                        id="pl-riskpct"
                        value={riskPct}
                        onChange={(e) => setRiskPct(e.target.value)}
                        inputMode="decimal"
                      />
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <Label htmlFor="pl-fixedcash">
                        Fixed cash risk ({account?.currency ?? "USD"})
                      </Label>
                      <Input
                        id="pl-fixedcash"
                        value={fixedCash}
                        onChange={(e) => setFixedCash(e.target.value)}
                        inputMode="decimal"
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label htmlFor="pl-volume">
                      Volume lots (optional — auto-sized when empty)
                    </Label>
                    <Input
                      id="pl-volume"
                      value={volume}
                      onChange={(e) => setVolume(e.target.value)}
                      inputMode="decimal"
                      placeholder="auto"
                    />
                  </div>
                </div>

                {/* Classification */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="pl-strategy">Strategy</Label>
                    <select
                      id="pl-strategy"
                      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                      value={strategyId}
                      onChange={(e) => setStrategyId(e.target.value)}
                    >
                      <option value="">— none —</option>
                      {strategies.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-setuptype">Setup type</Label>
                    <Input
                      id="pl-setuptype"
                      value={setupType}
                      onChange={(e) => setSetupType(e.target.value)}
                      placeholder="e.g. OB retest"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-timeframe">Timeframe</Label>
                    <Input
                      id="pl-timeframe"
                      value={timeframe}
                      onChange={(e) => setTimeframe(e.target.value)}
                      placeholder="H1"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-session">Session</Label>
                    <Input
                      id="pl-session"
                      value={session}
                      onChange={(e) => setSession(e.target.value)}
                      placeholder="London"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-entrytime">Planned entry time</Label>
                    <Input
                      id="pl-entrytime"
                      type="datetime-local"
                      value={plannedEntryTime}
                      onChange={(e) => setPlannedEntryTime(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pl-expiry">Plan expires at</Label>
                    <Input
                      id="pl-expiry"
                      type="datetime-local"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                    />
                  </div>
                </div>

                {/* Setup labels (§8) */}
                <div className="space-y-1">
                  <Label htmlFor="pl-label">Setup label (ICT/SMC vocabulary — optional)</Label>
                  <Input
                    id="pl-label"
                    value={setupLabel}
                    onChange={(e) => setSetupLabel(e.target.value)}
                    placeholder="e.g. Liquidity sweep + FVG"
                  />
                  <div className="flex flex-wrap gap-1 pt-1">
                    {SETUP_LABEL_SUGGESTIONS.map((s) => (
                      <button
                        key={s.label}
                        title={s.hint}
                        className="rounded-full border border-border px-2 py-0.5 text-xs hover:bg-muted"
                        onClick={() => setSetupLabel(s.label)}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Notes */}
                <div className="grid grid-cols-1 gap-3">
                  <NoteField id="pl-bias" label="Market bias" value={bias} onChange={setBias} />
                  <NoteField
                    id="pl-rationale"
                    label="Setup rationale"
                    value={rationale}
                    onChange={setRationale}
                  />
                  <NoteField
                    id="pl-confirm"
                    label="Entry confirmation"
                    value={entryConfirmation}
                    onChange={setEntryConfirmation}
                  />
                  <NoteField
                    id="pl-liquidity"
                    label="Liquidity target"
                    value={liquidityTarget}
                    onChange={setLiquidityTarget}
                  />
                  <NoteField
                    id="pl-invalidation"
                    label="Invalidation condition"
                    value={invalidation}
                    onChange={setInvalidation}
                  />
                  <NoteField
                    id="pl-notes"
                    label="Additional notes"
                    value={notes}
                    onChange={setNotes}
                  />
                </div>

                {/* Checklist (§7) */}
                <div className="space-y-1">
                  <Label htmlFor="pl-template">Pre-trade checklist</Label>
                  <select
                    id="pl-template"
                    className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                    value={templateId}
                    onChange={(e) => {
                      setTemplateId(e.target.value);
                      setCheckedItems([]);
                    }}
                  >
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.items.filter((i) => i.enabled).length} items)
                      </option>
                    ))}
                  </select>
                  <div className="space-y-2 rounded-md border border-border p-2">
                    {groupedChecklist.length === 0 && (
                      <p className="text-xs text-muted-foreground">
                        No enabled items in this template.
                      </p>
                    )}
                    {groupedChecklist.map(([category, items]) => (
                      <div key={category}>
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          {category.replaceAll("_", " ")}
                        </p>
                        {items.map((item) => (
                          <label key={item.id} className="flex items-center gap-2 py-0.5 text-sm">
                            <input
                              type="checkbox"
                              checked={checkedItems.includes(item.id)}
                              onChange={(e) =>
                                setCheckedItems((ids) =>
                                  e.target.checked
                                    ? [...ids, item.id]
                                    : ids.filter((id) => id !== item.id),
                                )
                              }
                            />
                            {item.label}
                          </label>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Save */}
                <div className="flex gap-2 pt-1">
                  <Button
                    disabled={pending || !accountId || !symbolInput.trim()}
                    onClick={savePlan}
                  >
                    {editingPlanId ? "Update draft" : "Save plan as DRAFT"}
                  </Button>
                  {editingPlanId && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setEditingPlanId(null);
                        setMessage("Editing cancelled — the saved draft is unchanged.");
                      }}
                    >
                      Cancel edit
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right: calculator + RR visual (§4/§9) */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Live calculation (server engine)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {!preview && (
                  <p className="text-muted-foreground">
                    Fill account, symbol, entry and stop-loss — numbers appear here.
                  </p>
                )}
                {preview && (
                  <>
                    <CalcRow
                      label="Stop-loss distance"
                      value={`${preview.stopLossDistancePips ?? "—"} pips (${preview.stopLossDistancePrice ?? "—"})`}
                    />
                    <CalcRow
                      label="Pip value / lot"
                      value={
                        preview.pipValuePerLot != null
                          ? `${preview.pipValuePerLot} ${account?.currency ?? ""}${preview.conversionStale ? " (STALE rates)" : preview.conversionEstimated ? " (estimated rates)" : ""}`
                          : "—"
                      }
                    />
                    <CalcRow
                      label="Intended risk budget"
                      value={
                        preview.intendedRisk != null
                          ? `${preview.intendedRisk} ${account?.currency ?? ""}`
                          : "—"
                      }
                    />
                    <CalcRow
                      label={
                        volume.trim() ? "Planned volume (grid-floored)" : "Normalized lot size"
                      }
                      value={
                        preview.plannedVolumeUsed != null
                          ? `${preview.plannedVolumeUsed} lots${preview.theoreticalLots != null && volume.trim() ? "" : preview.theoreticalLots != null ? ` (theoretical ${preview.theoreticalLots})` : ""}`
                          : "—"
                      }
                    />
                    <CalcRow
                      label="Estimated ACTUAL risk"
                      value={
                        preview.estimatedActualRisk != null
                          ? `${preview.estimatedActualRisk} ${account?.currency ?? ""} (${preview.estimatedActualRiskPercent ?? "—"}%)`
                          : "—"
                      }
                    />
                    <CalcRow
                      label="Remaining risk budget"
                      value={
                        preview.remainingRiskBudget != null
                          ? `${preview.remainingRiskBudget} ${account?.currency ?? ""}`
                          : "—"
                      }
                    />
                    <CalcRow
                      label="Margin estimate"
                      value={
                        preview.marginEstimate != null
                          ? `${preview.marginEstimate} ${account?.currency ?? ""}${preview.marginApproximate ? " (approx.)" : ""}`
                          : preview.marginEstimateQuote != null
                            ? `${preview.marginEstimateQuote} (quote ccy)`
                            : "—"
                      }
                    />
                    <CalcRow
                      label="Notional exposure"
                      value={
                        preview.notionalExposureQuote != null
                          ? `${preview.notionalExposureQuote} (quote ccy)${preview.notionalExposureAccount != null ? ` ≈ ${preview.notionalExposureAccount} ${account?.currency ?? ""}` : ""}`
                          : "—"
                      }
                    />
                    {/* Targets (§9) */}
                    <div className="pt-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Targets — partial exits of ONE position
                      </p>
                      {preview.targets.length === 0 && (
                        <p className="text-muted-foreground">No targets entered.</p>
                      )}
                      {preview.targets.map((t) => (
                        <CalcRow
                          key={t.level}
                          label={`TP${t.level}${t.partialPercent != null ? ` (${t.partialPercent}%)` : ""}`}
                          value={
                            t.valid
                              ? `${t.price} · ${t.distancePips ?? "—"} pips · R:R ${t.rrRatio ?? "—"}${t.rewardAccount != null ? ` · reward ≈ ${t.rewardAccount}` : ""}`
                              : `invalid: ${t.error ?? "check the price"}`
                          }
                          tone={t.valid ? undefined : "warn"}
                        />
                      ))}
                      <CalcRow
                        label={`Blended R:R${preview.blendBasis ? ` (${preview.blendBasis.replaceAll("_", " ").toLowerCase()})` : ""}`}
                        value={
                          preview.blendedRR != null
                            ? `${preview.blendedRR}${preview.blendedRewardAccount != null ? ` · blended reward ≈ ${preview.blendedRewardAccount} ${account?.currency ?? ""}` : ""}`
                            : "—"
                        }
                      />
                    </div>
                    {/* RR visual */}
                    <RiskRewardVisual
                      entry={num(preview.entryPrice)}
                      stopLoss={num(preview.stopLossPrice)}
                      targets={preview.targets.map((t) => ({
                        level: t.level,
                        price: num(t.price),
                        rr: num(t.rrRatio),
                      }))}
                      direction={direction}
                    />
                    {/* Disclosure */}
                    {preview.warnings.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-xs text-amber-700">
                        {preview.warnings.map((w, i) => (
                          <li key={i}>{w.message}</li>
                        ))}
                      </ul>
                    )}
                    {preview.errors.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-xs text-red-700">
                        {preview.errors.map((e, i) => (
                          <li key={i}>{e.message}</li>
                        ))}
                      </ul>
                    )}
                    {preview.assumptions.length > 0 && (
                      <details className="pt-1">
                        <summary className="cursor-pointer text-xs text-muted-foreground">
                          Calculation assumptions ({preview.assumptions.length})
                        </summary>
                        <ul className="list-disc space-y-0.5 pl-4 pt-1 text-xs text-muted-foreground">
                          {preview.assumptions.map((a, i) => (
                            <li key={i}>{a}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Risk validation</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p className="text-xs text-muted-foreground">
                  Save the plan first — validation checks the plan against your risk profile. Only
                  the server can approve a plan.
                </p>
                {detail && <ValidationPanel detail={detail} />}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">
                  News risk at planned entry (economic calendar)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {!newsPreview && (
                  <p className="text-muted-foreground">
                    Enter an instrument — relevant calendar events appear here.
                  </p>
                )}
                {newsPreview?.decision && <NewsRiskPanel preview={newsPreview} />}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* ═══ DASHBOARD TAB ═══ */}
      {tab === "dashboard" && (
        <DashboardTab
          dashboard={initialDashboard}
          pending={pending}
          onOpen={openPlan}
          onEdit={loadDraftForEdit}
          detail={detail}
          exec={{
            status: execStatus,
            entry: execEntry,
            volume: execVolume,
            spread: execSpread,
            notes: execNotes,
          }}
          setExec={(patch) => {
            if ("status" in patch)
              setExecStatus(patch.status as "AS_PLANNED" | "MODIFIED" | "NOT_EXECUTED");
            if ("entry" in patch) setExecEntry(patch.entry);
            if ("volume" in patch) setExecVolume(patch.volume);
            if ("spread" in patch) setExecSpread(patch.spread);
            if ("notes" in patch) setExecNotes(patch.notes);
          }}
          onTransition={(planId, action) => {
            setDetail(null);
            run(() => action(planId));
          }}
          onExecutionConfirm={(planId) => {
            const plan = detail;
            if (!plan) return;
            if (execStatus === "NOT_EXECUTED") {
              setDetail(null);
              run(() =>
                confirmExecutionAction(planId, {
                  executionStatus: "NOT_EXECUTED",
                  executionNotes: execNotes || undefined,
                }),
              );
              return;
            }
            setDetail(null);
            run(() =>
              confirmExecutionAction(planId, {
                executionStatus: execStatus,
                actualEntry: execEntry,
                actualVolume: execVolume,
                executionSpread: execSpread === "" ? null : Number(execSpread),
                executionNotes: execNotes || undefined,
              }),
            );
          }}
          onCloseDetail={() => setDetail(null)}
        />
      )}

      {/* ═══ CHECKLISTS TAB ═══ */}
      {tab === "checklists" && (
        <ForexPlannerChecklistManager templates={templates} strategies={strategies} />
      )}
    </div>
  );
}

// ─── subcomponents ───────────────────────────────────────────────────────────

function QuoteBadge({ source, label }: { source: string; label: string }) {
  const tone =
    source === "LIVE_MT5"
      ? "bg-emerald-600/10 text-emerald-700 border-emerald-600/40"
      : source === "CACHED"
        ? "bg-sky-600/10 text-sky-700 border-sky-600/40"
        : source === "STALE"
          ? "bg-amber-600/10 text-amber-700 border-amber-600/40"
          : "bg-muted text-muted-foreground border-border";
  return (
    <span className={`rounded border px-1.5 py-0.5 font-semibold ${tone}`}>
      {source === "LIVE_MT5" ? "LIVE" : source} · {label}
    </span>
  );
}

function NoteField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        className="min-h-[56px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function CalcRow({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border/40 pb-1 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className={`text-right font-medium ${tone === "warn" ? "text-amber-700" : ""}`}>
        {value}
      </span>
    </div>
  );
}

/** §9 — price-scaled risk/reward strip: red risk zone, green reward zones. */
function RiskRewardVisual({
  entry,
  stopLoss,
  targets,
  direction,
}: {
  entry: number | null;
  stopLoss: number | null;
  targets: { level: number; price: number | null; rr: number | null }[];
  direction: PlannerDirection;
}) {
  if (entry == null || stopLoss == null || entry <= 0 || stopLoss <= 0 || entry === stopLoss)
    return null;
  const validTargets = targets.filter((t) => t.price != null && t.price > 0) as {
    level: number;
    price: number;
    rr: number | null;
  }[];
  const lo = Math.min(entry, stopLoss, ...validTargets.map((t) => t.price));
  const hi = Math.max(entry, stopLoss, ...validTargets.map((t) => t.price));
  if (hi === lo) return null;
  const x = (p: number) => ((p - lo) / (hi - lo)) * 100;
  const riskGoesDown = direction === "BUY";
  return (
    <div className="pt-2">
      <p className="pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Risk / reward map
      </p>
      <div className="relative h-10 w-full overflow-hidden rounded-md border border-border bg-muted/40">
        {/* risk zone */}
        <div
          className="absolute inset-y-0 bg-red-600/25"
          style={{
            left: `${Math.min(x(entry), x(stopLoss))}%`,
            width: `${Math.abs(x(entry) - x(stopLoss))}%`,
          }}
        />
        {/* reward zones */}
        {validTargets.map((t) => (
          <div
            key={t.level}
            className="absolute inset-y-0 bg-emerald-600/25"
            style={{
              left: `${Math.min(x(entry), x(t.price))}%`,
              width: `${Math.abs(x(entry) - x(t.price))}%`,
            }}
          />
        ))}
        {/* entry + SL + TPs markers */}
        <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `${x(entry)}%` }} />
        <div className="absolute inset-y-0 w-0.5 bg-red-700" style={{ left: `${x(stopLoss)}%` }} />
        {validTargets.map((t) => (
          <div
            key={t.level}
            className="absolute inset-y-0 w-0.5 bg-emerald-700"
            style={{ left: `${x(t.price)}%` }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 pt-1 text-xs text-muted-foreground">
        <span>entry {entry}</span>
        <span className="text-red-700">SL {stopLoss}</span>
        {validTargets.map((t) => (
          <span key={t.level} className="text-emerald-700">
            TP{t.level} {t.price}
            {t.rr != null && ` (1:${t.rr})`}
          </span>
        ))}
        <span>{riskGoesDown ? "risk below entry (BUY)" : "risk above entry (SELL)"}</span>
      </div>
    </div>
  );
}

function NewsOutcomeBadge({ outcome }: { outcome: string }) {
  const tone =
    outcome === "ALLOW"
      ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-700"
      : outcome === "ALLOW_WITH_WARNING"
        ? "border-amber-600/40 bg-amber-600/10 text-amber-700"
        : outcome === "BLOCK"
          ? "border-red-600/40 bg-red-600/10 text-red-700"
          : "border-border bg-muted text-muted-foreground";
  return <span className={`rounded border px-2 py-0.5 text-xs font-bold ${tone}`}>{outcome}</span>;
}

/** §9 — planner news panel: next relevant events + decision + disclosure. */
function NewsRiskPanel({
  preview,
  snapshot,
}: {
  preview?: NewsPreview;
  snapshot?: Record<string, unknown> | null;
}) {
  const decision = preview?.decision ?? (snapshot as NewsPreview["decision"] | null);
  const relevance = preview?.relevance ?? null;
  if (!decision) return <p className="text-muted-foreground">No news evaluation recorded.</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <NewsOutcomeBadge outcome={decision.outcome} />
        <span className="text-xs text-muted-foreground">
          severity {decision.severity} · blackout {decision.blackoutStatus} · at{" "}
          {decision.evaluatedAt.slice(0, 16).replace("T", " ")}Z
        </span>
      </div>
      {relevance && (
        <p className="text-xs text-muted-foreground">
          Mapped currencies: {relevance.currencies.join(", ") || "—"} — {relevance.rationale}
          {!relevance.known && " (relevance could NOT be determined)"}
        </p>
      )}
      {decision.reasons.length > 0 && (
        <ul className="list-disc space-y-1 pl-4 text-xs">
          {decision.reasons.map((r, i) => (
            <li key={i}>
              <b>{r.code}</b>: {r.message}
            </li>
          ))}
        </ul>
      )}
      {decision.relevantEvents.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Relevant events
          </p>
          <ul className="space-y-0.5 pt-1 text-xs">
            {decision.relevantEvents.map((e) => (
              <li key={e.id}>
                {e.impact} · {e.eventName} ({e.currency}) · {e.status} ·{" "}
                {localTimeShort(e.scheduledAt)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Data freshness:{" "}
        {decision.dataFreshness.available
          ? `last sync ${decision.dataFreshness.lastSuccessAt?.slice(0, 16).replace("T", " ")}Z${decision.dataFreshness.stale ? " (STALE)" : ""}`
          : "NO calendar data ever synchronized"}
      </p>
      <p className="text-xs">{decision.recommendedAction}</p>
      <p className="text-xs text-muted-foreground">
        Decision support only — the calendar never predicts market direction.
      </p>
    </div>
  );
}

function localTimeShort(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(
      new Date(iso),
    );
  } catch {
    return iso;
  }
}

function ValidationPanel({ detail }: { detail: PlanDetailView }) {
  const d = detail.riskDecision as {
    outcome?: string;
    severity?: string;
    violatedRules?: { code: string; message: string; action?: string }[];
    warnings?: { code: string; message: string }[];
    recommendedAction?: string;
    evaluatedAt?: string;
    remainingRiskBudget?: Record<string, unknown>;
    assumptions?: string[];
  } | null;
  if (!d) {
    return (
      <p className="text-muted-foreground">Not validated yet — run Validate on a saved plan.</p>
    );
  }
  const tone =
    d.outcome === "ALLOW" ? "emerald" : d.outcome === "ALLOW_WITH_WARNING" ? "amber" : "red";
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span
          className={`rounded border px-2 py-0.5 text-xs font-bold ${
            tone === "emerald"
              ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-700"
              : tone === "amber"
                ? "border-amber-600/40 bg-amber-600/10 text-amber-700"
                : "border-red-600/40 bg-red-600/10 text-red-700"
          }`}
        >
          {d.outcome}
        </span>
        <span className="text-xs text-muted-foreground">
          severity {d.severity} · {d.evaluatedAt}
        </span>
      </div>
      {(d.violatedRules ?? []).length > 0 && (
        <ul className="list-disc space-y-1 pl-4 text-xs">
          {d.violatedRules!.map((r, i) => (
            <li key={i} className={r.action === "BLOCK" ? "text-red-700" : "text-amber-700"}>
              <b>{r.code}</b> ({r.action ?? "WARN"}): {r.message}
            </li>
          ))}
        </ul>
      )}
      {d.recommendedAction && (
        <p className="text-xs">
          Recommended action: <b>{d.recommendedAction}</b>
        </p>
      )}
      {d.remainingRiskBudget && (
        <p className="text-xs text-muted-foreground">
          Budget: daily {String(d.remainingRiskBudget.dailyLossRemaining ?? "—")} · per-trade{" "}
          {String(d.remainingRiskBudget.perTradeRiskRemaining ?? "—")} · open risk{" "}
          {String(d.remainingRiskBudget.openRiskRemaining ?? "—")}
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">Assumptions</summary>
        <ul className="list-disc space-y-0.5 pl-4 pt-1 text-xs text-muted-foreground">
          {(d.assumptions ?? []).map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

// ─── dashboard tab ───────────────────────────────────────────────────────────

function DashboardTab({
  dashboard,
  detail,
  pending,
  onOpen,
  onEdit,
  onTransition,
  onExecutionConfirm,
  onCloseDetail,
  exec,
  setExec,
}: {
  dashboard: PlannerDashboard;
  detail: PlanDetailView | null;
  pending: boolean;
  onOpen: (planId: string) => void;
  onEdit: (plan: PlanListItemView) => void;
  onTransition: (
    planId: string,
    action: (id: string) => Promise<{ ok: boolean; message: string }>,
  ) => void;
  onExecutionConfirm: (planId: string) => void;
  onCloseDetail: () => void;
  exec: { status: string; entry: string; volume: string; spread: string; notes: string };
  setExec: (patch: Record<string, string>) => void;
}) {
  const statusRows: [string, PlanListItemView[]][] = [
    ["DRAFT", dashboard.todayPlans.filter((p) => p.status === "DRAFT")],
    ["READY", dashboard.todayPlans.filter((p) => p.status === "READY")],
    ["BLOCKED", dashboard.todayPlans.filter((p) => p.status === "BLOCKED")],
    ["ACTIVE", dashboard.todayPlans.filter((p) => p.status === "ACTIVE")],
    ["EXECUTED", dashboard.todayPlans.filter((p) => p.status === "EXECUTED")],
    ["MISSED", dashboard.todayPlans.filter((p) => p.status === "MISSED")],
  ];
  const risk = dashboard.risk;
  return (
    <div className="space-y-4">
      {/* Risk summary (§14) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Risk summary {risk ? `· ${risk.currency}` : ""}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {risk ? (
            <>
              <Stat label="Equity" value={risk.equity.toFixed(2)} />
              <Stat
                label="Open risk"
                value={
                  risk.openRisk != null
                    ? `${risk.openRisk.toFixed(2)} (${risk.openRiskPercent?.toFixed(2) ?? "—"}%)`
                    : "—"
                }
              />
              <Stat
                label="Daily loss remaining"
                value={
                  risk.dailyLossRemaining != null
                    ? risk.dailyLossRemaining.toFixed(2)
                    : "no limit set"
                }
              />
              <Stat
                label="Free margin"
                value={risk.freeMargin != null ? risk.freeMargin.toFixed(2) : "—"}
              />
              <Stat
                label="Planned open risk"
                value={`${risk.plannedOpenRisk.toFixed(2)} (${risk.plannedOpenRiskCount} plans)`}
              />
              <Stat label="Open positions" value={String(risk.openPositionCount)} />
            </>
          ) : (
            <p className="text-muted-foreground">No FOREX account selected.</p>
          )}
        </CardContent>
        {risk && risk.assumptions.length > 0 && (
          <CardContent className="pt-0">
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                Disclosed assumptions ({risk.assumptions.length})
              </summary>
              <ul className="list-disc pl-4 pt-1 text-xs text-muted-foreground">
                {risk.assumptions.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </details>
          </CardContent>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Today's plans */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Today&apos;s plans</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {statusRows.map(([status, plans]) => (
              <div key={status}>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {status} ({plans.length})
                </p>
                {plans.length === 0 && <p className="text-xs text-muted-foreground">—</p>}
                {plans.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 py-1 text-sm last:border-0"
                  >
                    <span>
                      <b>{p.symbol}</b> {p.direction} @ {p.plannedEntry}
                      {p.riskAmount != null && ` · risk ${p.riskAmount}`}
                      {p.plannedRR != null && ` · 1:${p.plannedRR}`}
                      {p.checklistPercent != null && ` · checklist ${p.checklistPercent}%`}
                      {p.riskOutcome && ` · ${p.riskOutcome}`}
                    </span>
                    <span className="flex gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => onOpen(p.id)}
                      >
                        Open
                      </Button>
                      {p.status === "DRAFT" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={pending}
                          onClick={() => onEdit(p)}
                        >
                          Edit
                        </Button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Plan quality (§14) */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Plan quality</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <QualityList
              title="Missing fields (SL / risk mode)"
              items={dashboard.planQuality.missingFieldsPlans}
            />
            <QualityList
              title="Never server-validated"
              items={dashboard.planQuality.unvalidatedPlans}
            />
            <QualityList
              title="Incomplete checklists"
              items={dashboard.planQuality.incompleteChecklists}
            />
            <QualityList title="R:R below 1:1" items={dashboard.planQuality.poorRRPlans} />
          </CardContent>
        </Card>
      </div>

      {/* Plan detail + lifecycle actions */}
      {detail && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-base">
              <span>
                {detail.symbol} {detail.direction} — {detail.status}
              </span>
              <Button variant="ghost" size="sm" onClick={onCloseDetail}>
                Close
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-1 text-sm lg:col-span-2">
              <p>
                Planned entry {detail.plannedEntry} · SL {detail.stopLoss ?? "—"} · volume{" "}
                {detail.plannedVolume ?? "engine-sized"} · planned risk {detail.riskAmount ?? "—"} (
                {detail.riskPercent ?? "—"}%) · R:R{" "}
                {detail.plannedRR != null ? `1:${detail.plannedRR}` : "—"}
              </p>
              {detail.targets.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Targets:{" "}
                  {detail.targets
                    .map(
                      (t) =>
                        `TP${t.level} ${t.price}${t.partialPercent != null ? ` (${t.partialPercent}%)` : ""}`,
                    )
                    .join(" · ")}
                </p>
              )}
              {detail.statusReason && (
                <p className="text-xs text-muted-foreground">Status: {detail.statusReason}</p>
              )}
              {detail.execution.executedAt && (
                <p className="text-xs">
                  Executed {detail.execution.executionStatus} at {detail.execution.actualEntry} ×{" "}
                  {detail.execution.actualVolume} lots
                  {detail.execution.slippagePips != null &&
                    ` · slippage ${detail.execution.slippagePips} pips`}
                  {detail.journalTradeId && " · converted to journal"}
                </p>
              )}
              {detail.checklistResults && (
                <p className="text-xs text-muted-foreground">
                  Checklist:{" "}
                  {checklistCompletionByCategory(detail.checklistResults)
                    .map((g) => `${g.label} ${g.checked}/${g.total}`)
                    .join(" · ") || "no items"}
                </p>
              )}
              {/* History */}
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  Status history ({detail.history.length})
                </summary>
                <ul className="list-disc pl-4 pt-1 text-xs text-muted-foreground">
                  {detail.history.map((h, i) => (
                    <li key={i}>
                      {h.fromStatus ?? "∅"} → {h.toStatus} — {h.reason ?? "—"} ({h.at})
                    </li>
                  ))}
                </ul>
              </details>
              {/* MT5 match (§12) */}
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  MT5 position match{" "}
                  {detail.execution.matchedMt5PositionId ? "(linked)" : "(suggestions)"}
                </summary>
                {detail.matchCandidates.length === 0 && (
                  <p className="pl-4 pt-1 text-xs text-muted-foreground">No candidates found.</p>
                )}
                {detail.matchCandidates.map((c) => (
                  <div key={c.positionId} className="pl-4 pt-1 text-xs">
                    <b>{c.strength}</b> ({c.score}) {c.ticket} {c.symbol} {c.direction}{" "}
                    {c.volumeLots} lots @ {c.entryPrice} ({c.openTime})
                    <br />
                    matched: {c.matched.join(", ") || "—"}
                    {c.mismatches.length > 0 && <> · mismatches: {c.mismatches.join(", ")}</>}
                    <Button
                      variant="outline"
                      size="sm"
                      className="ml-2"
                      disabled={pending}
                      onClick={() =>
                        onTransition(detail.id, (id) => linkMt5PositionAction(id, c.positionId))
                      }
                    >
                      Link this position
                    </Button>
                  </div>
                ))}
              </details>
            </div>

            {/* Lifecycle actions */}
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {["DRAFT", "BLOCKED", "READY"].includes(detail.status) && (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => validatePlanAction(id))}
                  >
                    Validate risk
                  </Button>
                )}
                {detail.status === "READY" && (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => activatePlanAction(id))}
                  >
                    Activate
                  </Button>
                )}
                {detail.status === "BLOCKED" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => movePlanToDraftAction(id))}
                  >
                    Back to draft
                  </Button>
                )}
                {detail.status === "ACTIVE" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => markMissedPlanAction(id))}
                  >
                    Mark missed
                  </Button>
                )}
                {!["EXECUTED", "REVIEWED", "CANCELLED", "EXPIRED", "MISSED"].includes(
                  detail.status,
                ) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => cancelPlanAction(id))}
                  >
                    Cancel
                  </Button>
                )}
                {detail.status === "EXECUTED" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => reviewPlanAction(id))}
                  >
                    Mark reviewed
                  </Button>
                )}
                {["EXECUTED", "REVIEWED"].includes(detail.status) && !detail.journalTradeId && (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => convertPlanToJournalAction(id))}
                  >
                    Convert to journal trade
                  </Button>
                )}
                {detail.journalTradeId && (
                  <a className="action-link text-xs" href="/app/forex-journal">
                    View in journal
                  </a>
                )}
                {detail.execution.matchedMt5PositionId && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => onTransition(detail.id, (id) => unlinkMt5PositionAction(id))}
                  >
                    Unlink MT5 position
                  </Button>
                )}
              </div>

              {/* Execution confirmation (§12) */}
              {detail.status === "ACTIVE" && (
                <div className="space-y-2 rounded-md border border-border p-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Record execution (after you traded in MT5)
                  </p>
                  <select
                    aria-label="Execution status"
                    className="flex h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
                    value={exec.status}
                    onChange={(e) => setExec({ status: e.target.value })}
                  >
                    <option value="AS_PLANNED">Executed as planned</option>
                    <option value="MODIFIED">Executed with modifications</option>
                    <option value="NOT_EXECUTED">Not executed</option>
                  </select>
                  {exec.status !== "NOT_EXECUTED" && (
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        aria-label="Actual entry"
                        placeholder="Actual entry"
                        value={exec.entry}
                        onChange={(e) => setExec({ entry: e.target.value })}
                        inputMode="decimal"
                      />
                      <Input
                        aria-label="Actual volume"
                        placeholder="Actual lots"
                        value={exec.volume}
                        onChange={(e) => setExec({ volume: e.target.value })}
                        inputMode="decimal"
                      />
                      <Input
                        aria-label="Execution spread (pips)"
                        placeholder="Spread (pips)"
                        value={exec.spread}
                        onChange={(e) => setExec({ spread: e.target.value })}
                        inputMode="decimal"
                      />
                      <Input
                        aria-label="Execution notes"
                        placeholder="Notes"
                        value={exec.notes}
                        onChange={(e) => setExec({ notes: e.target.value })}
                      />
                    </div>
                  )}
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => onExecutionConfirm(detail.id)}
                  >
                    Confirm execution
                  </Button>
                </div>
              )}

              <ValidationPanelInline planId={detail.id} pending={pending} onOpen={onOpen} />
            </div>
          </CardContent>
        </Card>
      )}

      {/* History (§14) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Recent plans</CardTitle>
        </CardHeader>
        <CardContent
          className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
          role="region"
          aria-label="Scrollable trade plan table"
          tabIndex={0}
        >
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-1 pr-2">Symbol</th>
                <th className="py-1 pr-2">Status</th>
                <th className="py-1 pr-2">Planned</th>
                <th className="py-1 pr-2">Actual</th>
                <th className="py-1 pr-2">Risk</th>
                <th className="py-1 pr-2">R:R</th>
                <th className="py-1">Updated</th>
              </tr>
            </thead>
            <tbody>
              {dashboard.history.map((p) => (
                <tr key={p.id} className="border-b border-border/40">
                  <td className="py-1 pr-2">
                    {p.symbol} {p.direction}
                  </td>
                  <td className="py-1 pr-2">{p.status}</td>
                  <td className="py-1 pr-2">{p.plannedEntry}</td>
                  <td className="py-1 pr-2">{p.actualEntry ?? "—"}</td>
                  <td className="py-1 pr-2">{p.riskAmount ?? "—"}</td>
                  <td className="py-1 pr-2">{p.plannedRR != null ? `1:${p.plannedRR}` : "—"}</td>
                  <td className="py-1">{p.updatedAt.slice(0, 16).replace("T", " ")}</td>
                </tr>
              ))}
              {dashboard.history.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-2 text-muted-foreground">
                    No plans yet — create the first one in the Planner tab.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-medium">{value}</p>
    </div>
  );
}

function QualityList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="font-semibold">
        {title} {items.length > 0 && `(${items.length})`}
      </p>
      {items.length === 0 ? (
        <p className="text-muted-foreground">none</p>
      ) : (
        <ul className="list-disc pl-4">
          {items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Validation panel inside the detail card (fresh data via Open). */
function ValidationPanelInline({
  planId,
  pending,
  onOpen,
}: {
  planId: string;
  pending: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <Button variant="outline" size="sm" disabled={pending} onClick={() => onOpen(planId)}>
      Refresh validation & detail
    </Button>
  );
}
