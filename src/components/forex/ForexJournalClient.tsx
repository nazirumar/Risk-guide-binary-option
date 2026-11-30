"use client";

/**
 * Phase 5 — Forex journal client (§7).
 * Filters + trade list + guided create form + detail drawer with partial
 * close, attachments, review. Optional fields never block a valid save.
 */
import { useMemo, useState, useTransition } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createForexTradeAction } from "@/server/actions/forex-trades";
import {
  closeForexPositionAction,
  cancelForexTradeAction,
  updateForexTradeAction,
  saveTradeReviewAction,
  uploadTradeAttachmentAction,
  deleteTradeAttachmentAction,
  saveForexStrategyAction,
} from "@/server/actions/forex-journal";

export interface JournalRow {
  id: string;
  accountId: string;
  accountName: string;
  currency: string;
  openedAt: string;
  closedAt: string | null;
  symbol: string;
  direction: "LONG" | "SHORT";
  volumeLots: number;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  status: string;
  realizedPnl: number | null;
  realizedPips: number | null;
  rMultiple: number | null;
  strategyName: string | null;
  setupType: string | null;
  session: string | null;
  tags: string[];
  setupNotes: string | null;
  setupQuality: number | null;
  executionQuality: number | null;
  disciplineScore: number | null;
  followedPlan: boolean | null;
  entryScreenshotUrl: string | null;
  exitScreenshotUrl: string | null;
}

type Account = { id: string; name: string; currency: string };
type Strategy = {
  id: string;
  name: string;
  isActive: boolean;
  preferredInstruments: string[];
  preferredTimeframe: string | null;
};

const SETUP_SUGGESTIONS = [
  "ICT",
  "SMC",
  "Liquidity sweep",
  "Market structure shift",
  "Fair Value Gap",
  "Order Block",
  "Breaker Block",
  "Break of Structure",
  "Trend continuation",
  "Reversal",
  "Range trading",
  "Support & resistance",
];
const SESSION_OPTIONS = [
  "",
  "ASIAN",
  "LONDON",
  "NEW_YORK",
  "ASIAN_LONDON_OVERLAP",
  "LONDON_NY_OVERLAP",
  "OFF_HOURS",
];

function money(v: number | null, currency: string): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

const statusBadge = (s: string) =>
  s === "CLOSED"
    ? "border-border bg-muted text-muted-foreground"
    : s === "PARTIALLY_CLOSED"
      ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
      : s === "CANCELLED"
        ? "border-destructive/40 bg-destructive/10 text-destructive"
        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400";

export function ForexJournalClient({
  accounts,
  strategies,
  rows,
  selectedAccountId,
  filters,
}: {
  accounts: Account[];
  strategies: Strategy[];
  rows: JournalRow[];
  selectedAccountId: string | null;
  filters: Record<string, string>;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [selected, setSelected] = useState<JournalRow | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showStrategy, setShowStrategy] = useState(false);
  const currency = accounts.find((a) => a.id === selectedAccountId)?.currency ?? "USD";

  function applyFilters(form: HTMLFormElement) {
    const fd = new FormData(form);
    const q = new URLSearchParams();
    for (const [k, v] of fd.entries()) if (typeof v === "string" && v) q.set(k, v);
    window.location.href = `/app/forex-journal?${q.toString()}`;
  }

  return (
    <div className="space-y-6">
      {/* Filters */}
      <Card>
        <CardContent className="pt-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyFilters(e.currentTarget);
            }}
            className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8"
          >
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Account</Label>
              <select
                name="account"
                defaultValue={filters.account ?? selectedAccountId ?? ""}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">From</Label>
              <Input name="from" type="date" defaultValue={filters.from} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">To</Label>
              <Input name="to" type="date" defaultValue={filters.to} className="h-9" />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Symbol</Label>
              <Input
                name="symbol"
                placeholder="EURUSD"
                defaultValue={filters.symbol}
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Direction</Label>
              <select
                name="direction"
                defaultValue={filters.direction ?? ""}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                <option value="">All</option>
                <option value="LONG">BUY</option>
                <option value="SHORT">SELL</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Strategy</Label>
              <select
                name="strategy"
                defaultValue={filters.strategy ?? ""}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                <option value="">All</option>
                {strategies.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Outcome</Label>
              <select
                name="outcome"
                defaultValue={filters.outcome ?? ""}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                <option value="">All</option>
                <option value="WIN">Wins</option>
                <option value="LOSS">Losses</option>
                <option value="TIE">Break-even</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Status</Label>
              <select
                name="status"
                defaultValue={filters.status ?? ""}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              >
                <option value="">All</option>
                <option value="OPEN">Open</option>
                <option value="PARTIALLY_CLOSED">Partial</option>
                <option value="CLOSED">Closed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
            <div className="col-span-2 flex gap-2 sm:col-span-4 lg:col-span-8">
              <Button type="submit" size="sm">
                Apply filters
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowCreate(!showCreate)}
              >
                ＋ New trade
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowStrategy(!showStrategy)}
              >
                ⚙ Strategies
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {message ? <p className="rounded-md border p-3 text-sm">{message}</p> : null}

      {showCreate ? (
        <CreateTradeForm
          accounts={accounts}
          strategies={strategies}
          selectedAccountId={selectedAccountId}
          onDone={(m) => {
            setMessage(m);
            setShowCreate(false);
            startTransition(() => window.location.reload());
          }}
        />
      ) : null}
      {showStrategy ? (
        <StrategyForm
          onDone={(m) => {
            setMessage(m);
            setShowStrategy(false);
            startTransition(() => window.location.reload());
          }}
        />
      ) : null}

      {/* Trade list */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Trades ({rows.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <div
            className="overflow-x-auto touch-pan-x outline-none focus-visible:ring-2 focus-visible:ring-ring"
            role="region"
            aria-label="Scrollable journal table"
            tabIndex={0}
          >
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-1.5 pr-3">Opened</th>
                  <th className="py-1.5 pr-3">Symbol</th>
                  <th className="py-1.5 pr-3">Dir</th>
                  <th className="py-1.5 pr-3">Strategy</th>
                  <th className="py-1.5 pr-3">Entry</th>
                  <th className="py-1.5 pr-3">Lots</th>
                  <th className="py-1.5 pr-3">Pips</th>
                  <th className="py-1.5 pr-3">Net P&L</th>
                  <th className="py-1.5 pr-3">R</th>
                  <th className="py-1.5 pr-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-4 text-muted-foreground">
                      No forex trades match the filters.
                    </td>
                  </tr>
                ) : (
                  rows.map((r) => (
                    <tr
                      key={r.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Open journal entry for ${r.symbol}`}
                      className="cursor-pointer border-b last:border-b-0 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
                      onClick={() => setSelected(r)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelected(r);
                        }
                      }}
                    >
                      <td className="py-1.5 pr-3 tabular-nums">
                        {new Date(r.openedAt).toLocaleDateString("en-GB", {
                          year: "2-digit",
                          month: "short",
                          day: "numeric",
                        })}
                      </td>
                      <td className="py-1.5 pr-3 font-medium">{r.symbol}</td>
                      <td className="py-1.5 pr-3">{r.direction === "LONG" ? "BUY" : "SELL"}</td>
                      <td className="py-1.5 pr-3">{r.strategyName ?? "—"}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{r.entryPrice ?? "—"}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{r.volumeLots}</td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {r.realizedPips?.toFixed(1) ?? "—"}
                      </td>
                      <td
                        className={`py-1.5 pr-3 tabular-nums ${r.realizedPnl != null ? (r.realizedPnl > 0 ? "text-emerald-600 dark:text-emerald-400" : r.realizedPnl < 0 ? "text-destructive" : "") : ""}`}
                      >
                        {r.status === "OPEN" ? "—" : money(r.realizedPnl, r.currency)}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">{r.rMultiple?.toFixed(2) ?? "—"}</td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${statusBadge(r.status)}`}
                        >
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {selected ? (
        <TradeDetailDrawer
          row={selected}
          currency={selected.currency}
          onClose={() => setSelected(null)}
          onMessage={setMessage}
          onReload={() => startTransition(() => window.location.reload())}
          strategies={strategies}
        />
      ) : null}
    </div>
  );
}

// ─── guided create form (§7: optional fields never block saving) ─────────────

function CreateTradeForm({
  accounts,
  strategies,
  selectedAccountId,
  onDone,
}: {
  accounts: Account[];
  strategies: Strategy[];
  selectedAccountId: string | null;
  onDone: (msg: string) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});

  function submit(form: HTMLFormElement) {
    setErrors({});
    startTransition(async () => {
      const fd = new FormData(form);
      const res = await createForexTradeAction(fd);
      if (!res.ok) {
        setErrors(res.fieldErrors ?? {});
        return;
      }
      // Attach optional journal fields (best-effort, never blocks the trade).
      const tradeId = (res as { tradeId?: string }).tradeId;
      if (tradeId) {
        const journal: Record<string, unknown> = {};
        const strategyId = fd.get("strategyId");
        if (typeof strategyId === "string" && strategyId) journal.strategyId = strategyId;
        const setupType = fd.get("setupType");
        if (typeof setupType === "string" && setupType) journal.setupType = setupType;
        const session = fd.get("session");
        if (typeof session === "string" && session) journal.session = session;
        const tags = fd.get("tags");
        if (typeof tags === "string" && tags)
          journal.tags = tags
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean);
        const plannedRR = fd.get("plannedRR");
        if (typeof plannedRR === "string" && plannedRR) journal.plannedRR = Number(plannedRR);
        const entryReason = fd.get("entryReason");
        if (typeof entryReason === "string" && entryReason) journal.entryReason = entryReason;
        await updateForexTradeAction(tradeId, journal);
        onDone("Trade recorded.");
      } else {
        onDone("Trade recorded.");
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">New forex trade</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(e.currentTarget);
          }}
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
        >
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Account *</Label>
            <select
              name="tradingAccountId"
              defaultValue={selectedAccountId ?? ""}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Symbol *</Label>
            <Input name="asset" placeholder="EURUSD" required className="h-9" />
            <p className="text-[10px] text-destructive">{errors.asset}</p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Direction *</Label>
            <select
              name="direction"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              <option value="LONG">BUY (LONG)</option>
              <option value="SHORT">SELL (SHORT)</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Volume (lots) *</Label>
            <Input
              name="volumeLots"
              inputMode="decimal"
              placeholder="0.10"
              required
              className="h-9"
            />
            <p className="text-[10px] text-destructive">{errors.volumeLots}</p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Entry price *</Label>
            <Input
              name="entryPrice"
              inputMode="decimal"
              placeholder="1.08500"
              required
              className="h-9"
            />
            <p className="text-[10px] text-destructive">{errors.entryPrice}</p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Stop-loss</Label>
            <Input name="stopLoss" inputMode="decimal" className="h-9" />
            <p className="text-[10px] text-destructive">{errors.stopLoss}</p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Take-profit</Label>
            <Input name="takeProfit" inputMode="decimal" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Planned risk %</Label>
            <Input name="riskAmount" inputMode="decimal" placeholder="1.0" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Commission</Label>
            <Input name="commission" inputMode="decimal" placeholder="0" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Swap</Label>
            <Input name="swap" inputMode="decimal" placeholder="0" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Strategy</Label>
            <select
              name="strategyId"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              <option value="">—</option>
              {strategies
                .filter((s) => s.isActive)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Setup type</Label>
            <input
              name="setupType"
              list="setup-suggestions"
              placeholder="custom allowed"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            />
            <datalist id="setup-suggestions">
              {SETUP_SUGGESTIONS.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Planned R:R (e.g. 2)</Label>
            <Input name="plannedRR" inputMode="decimal" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Session</Label>
            <select
              name="session"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              {SESSION_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s || "auto"}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Tags (comma-sep)</Label>
            <Input name="tags" className="h-9" />
          </div>
          <div className="col-span-2 space-y-1 sm:col-span-3 lg:col-span-4">
            <Label className="text-xs text-muted-foreground">Entry reason</Label>
            <Input name="entryReason" className="h-9" />
          </div>
          <div className="col-span-2 sm:col-span-3 lg:col-span-4">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Record trade"}
            </Button>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Fields marked * are required; everything else can be filled in later from the trade
              detail. Values you type are manual entries; pips, R-multiple and realized P&L are
              calculated by the engine at close.
            </p>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

// ─── strategy library (compact manager) ──────────────────────────────────────

function StrategyForm({ onDone }: { onDone: (msg: string) => void }) {
  const [pending, startTransition] = useTransition();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          New strategy (your own naming — ICT/SMC optional)
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            startTransition(async () => {
              const res = await saveForexStrategyAction({
                name: fd.get("name"),
                description: fd.get("description") || null,
                marketConditions: fd.get("marketConditions") || null,
                preferredInstruments: String(fd.get("preferredInstruments") ?? "")
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
                preferredTimeframe: fd.get("preferredTimeframe") || null,
                entryCriteria: fd.get("entryCriteria") || null,
                exitCriteria: fd.get("exitCriteria") || null,
                riskRules: fd.get("riskRules") || null,
                tags: String(fd.get("tags") ?? "")
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              });
              onDone(res.ok ? res.message : res.message);
            });
          }}
          className="grid grid-cols-2 gap-3 sm:grid-cols-3"
        >
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Name *</Label>
            <Input name="name" required className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Market conditions</Label>
            <Input name="marketConditions" placeholder="trending / ranging" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Preferred timeframe</Label>
            <Input name="preferredTimeframe" placeholder="H1" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Instruments (comma-sep)</Label>
            <Input name="preferredInstruments" placeholder="EURUSD, GBPUSD" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Tags</Label>
            <Input name="tags" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Entry criteria</Label>
            <Input name="entryCriteria" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Exit criteria</Label>
            <Input name="exitCriteria" className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Risk rules</Label>
            <Input name="riskRules" className="h-9" />
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Create strategy"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

// ─── detail drawer: executions, attachments, review, close ───────────────────

function TradeDetailDrawer({
  row,
  currency,
  onClose,
  onMessage,
  onReload,
  strategies,
}: {
  row: JournalRow;
  currency: string;
  onClose: () => void;
  onMessage: (m: string) => void;
  onReload: () => void;
  strategies: Strategy[];
}) {
  const [pending, startTransition] = useTransition();
  const [reviewMsg, setReviewMsg] = useState<string | null>(null);
  const canClose = row.status === "OPEN" || row.status === "PARTIALLY_CLOSED";

  const remaining = useMemo(() => {
    void row;
    return null; // the server computes exact remaining volume on submit
  }, [row]);

  return (
    <Card className="border-primary/40">
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">
          {row.symbol} · {row.direction === "LONG" ? "BUY" : "SELL"} · {row.volumeLots} lots
        </CardTitle>
        <Button variant="ghost" size="sm" onClick={onClose}>
          ✕ Close
        </Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <p>
            <span className="text-muted-foreground">Entry:</span>{" "}
            <span className="tabular-nums">{row.entryPrice ?? "—"}</span>
          </p>
          <p>
            <span className="text-muted-foreground">Stop:</span>{" "}
            <span className="tabular-nums">{row.stopLoss ?? "—"}</span>
          </p>
          <p>
            <span className="text-muted-foreground">Target:</span>{" "}
            <span className="tabular-nums">{row.takeProfit ?? "—"}</span>
          </p>
          <p>
            <span className="text-muted-foreground">Status:</span> {row.status}
          </p>
          <p>
            <span className="text-muted-foreground">Realized:</span>{" "}
            <span className="tabular-nums">
              {row.status === "OPEN" ? "—" : money(row.realizedPnl, currency)}
            </span>
          </p>
          <p>
            <span className="text-muted-foreground">Pips:</span>{" "}
            <span className="tabular-nums">{row.realizedPips?.toFixed(1) ?? "—"}</span>
          </p>
          <p>
            <span className="text-muted-foreground">R:</span>{" "}
            <span className="tabular-nums">{row.rMultiple?.toFixed(2) ?? "—"}</span>
          </p>
          <p>
            <span className="text-muted-foreground">Session:</span> {row.session ?? "auto"}
          </p>
        </div>
        {row.setupNotes ? (
          <p className="whitespace-pre-line rounded-md bg-muted/50 p-3 text-sm">{row.setupNotes}</p>
        ) : null}
        {row.entryScreenshotUrl ? (
          <img
            src={row.entryScreenshotUrl}
            alt="entry chart"
            className="max-h-56 w-auto rounded-md border"
          />
        ) : null}

        {/* Partial / full close */}
        {canClose ? (
          <div className="rounded-md border p-3">
            <p className="mb-2 text-sm font-medium">Record a close execution (partial or full)</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const fd = new FormData(form);
                startTransition(async () => {
                  const res = await closeForexPositionAction(row.id, {
                    closingVolume: fd.get("closingVolume"),
                    exitPrice: fd.get("exitPrice"),
                    commission: Number(fd.get("commission") || 0),
                    swap: Number(fd.get("swap") || 0),
                    closeReason: (fd.get("closeReason") as string) || "MANUAL",
                    note: (fd.get("note") as string) || undefined,
                  });
                  onMessage(res.message);
                  if (res.ok) onReload();
                });
              }}
              className="grid grid-cols-2 gap-2 sm:grid-cols-3"
            >
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">Closing lots *</Label>
                <Input
                  name="closingVolume"
                  inputMode="decimal"
                  placeholder="0.05"
                  required
                  className="h-9"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">Exit price *</Label>
                <Input name="exitPrice" inputMode="decimal" required className="h-9" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">Commission</Label>
                <Input name="commission" inputMode="decimal" placeholder="0" className="h-9" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">Swap</Label>
                <Input name="swap" inputMode="decimal" placeholder="0" className="h-9" />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">Reason</Label>
                <select
                  name="closeReason"
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                >
                  {["MANUAL", "SL", "TP", "TRAIL_STOP", "TIME_EXIT", "PARTIAL", "OTHER"].map(
                    (r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ),
                  )}
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">Note</Label>
                <Input name="note" className="h-9" />
              </div>
              <div className="col-span-2 flex items-center gap-2 sm:col-span-3">
                <Button type="submit" size="sm" disabled={pending}>
                  {pending ? "Recording…" : "Record close"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    startTransition(async () => {
                      const res = await cancelForexTradeAction(row.id);
                      onMessage(res.message);
                      if (res.ok) onReload();
                    })
                  }
                >
                  Cancel trade (no executions)
                </Button>
                {remaining !== null ? (
                  <span className="text-xs text-muted-foreground">{remaining} lots remain</span>
                ) : null}
              </div>
            </form>
          </div>
        ) : null}

        {/* Review (§12) */}
        <div className="rounded-md border p-3">
          <p className="mb-2 text-sm font-medium">
            Trade review — quality is tracked SEPARATELY from the outcome
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              startTransition(async () => {
                const res = await saveTradeReviewAction(row.id, {
                  setupQuality: fd.get("setupQuality") ? Number(fd.get("setupQuality")) : null,
                  executionQuality: fd.get("executionQuality")
                    ? Number(fd.get("executionQuality"))
                    : null,
                  disciplineScore: fd.get("disciplineScore")
                    ? Number(fd.get("disciplineScore"))
                    : null,
                  ruleViolations: String(fd.get("ruleViolations") ?? "")
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                  lessonsLearned: (fd.get("lessonsLearned") as string) || null,
                });
                setReviewMsg(res.message);
                onReload();
              });
            }}
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Setup quality (1-5)</Label>
              <Input
                name="setupQuality"
                type="number"
                min={1}
                max={5}
                defaultValue={row.setupQuality ?? ""}
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Execution quality (1-5)</Label>
              <Input
                name="executionQuality"
                type="number"
                min={1}
                max={5}
                defaultValue={row.executionQuality ?? ""}
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Discipline (0-100)</Label>
              <Input
                name="disciplineScore"
                type="number"
                min={0}
                max={100}
                defaultValue={row.disciplineScore ?? ""}
                className="h-9"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Followed plan</Label>
              <Input
                value={row.followedPlan === true ? "yes" : row.followedPlan === false ? "no" : "—"}
                readOnly
                className="h-9"
              />
            </div>
            <div className="col-span-2 space-y-1 sm:col-span-4">
              <Label className="text-[11px] text-muted-foreground">
                Rule violations (comma-sep keys: IMPULSIVE_ENTRY, REVENGE_TRADING, OVERTRADING,
                EARLY_EXIT, MOVED_STOP, OUTSIDE_SESSION, NO_STOP_LOSS, OVERSIZED_POSITION)
              </Label>
              <Input name="ruleViolations" className="h-9" />
            </div>
            <div className="col-span-2 space-y-1 sm:col-span-4">
              <Label className="text-[11px] text-muted-foreground">Lessons learned</Label>
              <Input name="lessonsLearned" className="h-9" />
            </div>
            <div className="col-span-2 flex items-center gap-2 sm:col-span-4">
              <Button type="submit" size="sm" disabled={pending}>
                Save review
              </Button>
              {reviewMsg ? (
                <span className="text-xs text-muted-foreground">{reviewMsg}</span>
              ) : null}
            </div>
          </form>
        </div>

        {/* Attachments */}
        <div className="rounded-md border p-3">
          <p className="mb-2 text-sm font-medium">
            Attachments (screenshots served through an ownership-checked route)
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const fd = new FormData(form);
              const fileInput = form.querySelector<HTMLInputElement>("input[name=attachmentFile]");
              const file = fileInput?.files?.[0];
              if (!file) return;
              startTransition(async () => {
                const res = await uploadTradeAttachmentAction(
                  row.id,
                  file,
                  (fd.get("kind") as "ENTRY" | "EXIT" | "REVIEW" | "OTHER") || "OTHER",
                  (fd.get("caption") as string) || undefined,
                );
                onMessage(res.message);
                if (res.ok) onReload();
              });
            }}
            className="flex flex-wrap items-end gap-2"
          >
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">
                Image (PNG/JPEG/WebP/GIF ≤ 5MB)
              </Label>
              <Input
                name="attachmentFile"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="h-9 w-56"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Kind</Label>
              <select name="kind" className="h-9 rounded-md border bg-background px-2 text-sm">
                <option value="ENTRY">Entry</option>
                <option value="EXIT">Exit</option>
                <option value="REVIEW">Review</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">Caption</Label>
              <Input name="caption" className="h-9 w-48" />
            </div>
            <Button type="submit" size="sm" disabled={pending}>
              Upload
            </Button>
          </form>
          <div className="mt-2 flex flex-wrap gap-2">
            {[row.entryScreenshotUrl, row.exitScreenshotUrl].filter(Boolean).map((u, i) => (
              <img
                key={i}
                src={u as string}
                alt="chart"
                className="max-h-32 w-auto rounded border"
              />
            ))}
          </div>
          <DeleteAttachmentHelper tradeId={row.id} onMessage={onMessage} onReload={onReload} />
        </div>
      </CardContent>
    </Card>
  );
}

function DeleteAttachmentHelper({
  tradeId,
  onMessage,
  onReload,
}: {
  tradeId: string;
  onMessage: (m: string) => void;
  onReload: () => void;
}) {
  const [id, setId] = useState("");
  const [pending, startTransition] = useTransition();
  return (
    <div className="mt-2 flex items-center gap-2">
      <Input
        value={id}
        onChange={(e) => setId(e.target.value)}
        placeholder="attachment id to delete"
        className="h-8 w-56"
      />
      <Button
        size="sm"
        variant="outline"
        disabled={pending || !id}
        onClick={() =>
          startTransition(async () => {
            const res = await deleteTradeAttachmentAction(id);
            onMessage(res.message);
            if (res.ok) onReload();
          })
        }
      >
        Delete
      </Button>
    </div>
  );
}
