"use client";

/**
 * Phase 6 — MT5 Connection Center client (§15).
 * Live vs cached data is explicit everywhere (freshness badges); the token
 * is displayed exactly once; account identifiers are masked.
 */
import { useState, useTransition } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createMt5ConnectionAction,
  rotateMt5TokenAction,
  revokeMt5ConnectionAction,
  deleteMt5ConnectionAction,
  requestMt5SyncNowAction,
  mapMt5AccountAction,
} from "@/server/actions/mt5";

type Freshness = { freshness: string; label: string };
type PositionT = {
  ticket: string;
  symbol: string;
  symbolRaw: string;
  direction: string;
  volumeLots: number;
  entryPrice: number;
  currentPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number;
  swap: number;
  openTime: string;
  status: string;
  freshness: Freshness;
  riskAmount: number | null;
  riskPercent: number | null;
  riskBasis: string | null;
};
type AccountT = {
  id: string;
  loginMasked: string;
  brokerName: string | null;
  server: string | null;
  currency: string;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number | null;
  leverage: number | null;
  tradeMode: string | null;
  accountStatus: string;
  isMapped: boolean;
  riskGuardAccountId: string | null;
  openPositions: number;
  totalDeals: number;
  lastDealTime: string | null;
  freshness: Freshness;
};
type SessionT = {
  id: string;
  kind: string;
  status: string;
  startedAt: string;
  durationMs: number | null;
  error: string | null;
  stats: Record<string, number> | null;
};
type ConnectionT = {
  id: string;
  name: string;
  status: string;
  tokenPrefix: string;
  agentVersion: string | null;
  terminalName: string | null;
  terminalBuild: number | null;
  terminalCompany: string | null;
  lastHandshakeAt: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSyncDurationMs: number | null;
  syncNowRequested: boolean;
  freshness: Freshness;
  accounts: AccountT[];
  recentSessions: SessionT[];
};
type OverviewT = {
  connections: ConnectionT[];
  activeConnectionId: string | null;
  positions: PositionT[];
  dealStats: {
    total: number;
    first: string | null;
    last: string | null;
    importStatus: string;
  } | null;
  specsCount: number;
  quotes: {
    symbol: string;
    bid: number | null;
    ask: number | null;
    spreadPips: number | null;
    freshness: Freshness;
  }[];
  riskGuardAccounts: { id: string; name: string; currency: string }[];
};

const freshBadge = (f: Freshness) =>
  f.freshness === "LIVE"
    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
    : f.freshness === "RECENT"
      ? "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400"
      : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400";

const statusBadge = (s: string) =>
  s === "CONNECTED"
    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
    : s === "ERROR"
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : s === "SYNCING"
        ? "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400"
        : "border-border bg-muted text-muted-foreground";

const pnlClass = (v: number) =>
  v > 0 ? "text-emerald-600 dark:text-emerald-400" : v < 0 ? "text-destructive" : "";

function money(v: number | null, currency: string): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

export function Mt5ConnectionCenter({ overview }: { overview: OverviewT }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const active = overview.connections.find((c) => c.id === overview.activeConnectionId) ?? null;
  const accountCurrency = active?.accounts[0]?.currency ?? "USD";

  function run(fn: () => Promise<{ ok: boolean; message: string }>) {
    startTransition(async () => {
      const res = await fn();
      setMessage(res.message);
    });
  }

  return (
    <div className="space-y-6">
      {message ? <p className="rounded-md border p-3 text-sm">{message}</p> : null}
      {newToken ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <strong>Token (shown once — paste it into your MT5 connector now):</strong>
          <code className="ml-2 break-all">{newToken}</code>
        </p>
      ) : null}

      {/* Connection management */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Connections</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">New connection name</Label>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="My trading PC"
                className="h-9 w-56"
              />
            </div>
            <Button
              size="sm"
              disabled={pending || !newName.trim()}
              onClick={() =>
                startTransition(async () => {
                  const res = await createMt5ConnectionAction(newName);
                  setMessage(res.message);
                  if (res.ok && res.token) {
                    setNewToken(res.token);
                    setNewName("");
                  }
                })
              }
            >
              ＋ Create connection
            </Button>
            {active ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => run(() => requestMt5SyncNowAction(active.id))}
                >
                  Sync now
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await rotateMt5TokenAction(active.id);
                      setMessage(res.message);
                      if (res.ok && res.token) setNewToken(res.token);
                    })
                  }
                >
                  Rotate token
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => run(() => revokeMt5ConnectionAction(active.id))}
                >
                  Revoke
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => run(() => deleteMt5ConnectionAction(active.id))}
                >
                  Delete
                </Button>
              </>
            ) : null}
          </div>
          {overview.connections.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No connections yet. Create one, then enter its token in the MT5 connector.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-1.5 pr-3">Name</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5 pr-3">Token</th>
                    <th className="py-1.5 pr-3">Agent</th>
                    <th className="py-1.5 pr-3">Last sync</th>
                    <th className="py-1">Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.connections.map((c) => (
                    <tr
                      key={c.id}
                      className={`border-b last:border-b-0 ${c.id === overview.activeConnectionId ? "" : "opacity-60"}`}
                    >
                      <td className="py-1.5 pr-3 font-medium">
                        {c.name}
                        {c.syncNowRequested ? " ⏳sync requested" : ""}
                      </td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${statusBadge(c.status)}`}
                        >
                          {c.status}
                        </span>
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-xs">{c.tokenPrefix}</td>
                      <td className="py-1.5 pr-3 text-xs">{c.agentVersion ?? "—"}</td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${freshBadge(c.freshness)}`}
                        >
                          {c.freshness.label}
                        </span>
                      </td>
                      <td className="py-1 tabular-nums text-xs">
                        {c.lastSyncDurationMs != null
                          ? `${(c.lastSyncDurationMs / 1000).toFixed(1)}s`
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {active?.lastSyncError ? (
            <p className="rounded border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
              Last error: {active.lastSyncError}
            </p>
          ) : null}
          {active ? (
            <p className="text-xs text-muted-foreground">
              Diagnostics: terminal {active.terminalName ?? "—"}{" "}
              {active.terminalBuild != null ? `build ${active.terminalBuild}` : ""} ·{" "}
              {active.terminalCompany ?? "—"} · handshake{" "}
              {active.lastHandshakeAt ? new Date(active.lastHandshakeAt).toLocaleTimeString() : "—"}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {/* Account info */}
      {active && active.accounts.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Accounts (identifiers masked)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {active.accounts.map((a) => (
              <div key={a.id} className="rounded-md border p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                  <strong>#{a.loginMasked}</strong>
                  <span className="text-muted-foreground">
                    {a.brokerName ?? "—"} · {a.server ?? "—"} · {a.leverage ?? "—"}:1 ·{" "}
                    {a.tradeMode ?? "—"}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] ${freshBadge(a.freshness)}`}
                  >
                    {a.freshness.label}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
                  <p>
                    <span className="text-muted-foreground">Balance:</span>{" "}
                    {money(a.balance, a.currency)}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Equity:</span>{" "}
                    {money(a.equity, a.currency)}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Margin:</span>{" "}
                    {money(a.margin, a.currency)}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Free margin:</span>{" "}
                    {money(a.freeMargin, a.currency)}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Margin level:</span>{" "}
                    {a.marginLevel != null ? `${a.marginLevel.toFixed(1)}%` : "—"}
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">
                      Map to RiskGuard account
                    </Label>
                    <select
                      className="h-9 rounded-md border bg-background px-2 text-sm"
                      value={a.riskGuardAccountId ?? ""}
                      disabled={pending}
                      onChange={(e) =>
                        run(() =>
                          mapMt5AccountAction({
                            mt5AccountId: a.id,
                            riskGuardAccountId: e.target.value || null,
                          }),
                        )
                      }
                    >
                      <option value="">— unmapped —</option>
                      {overview.riskGuardAccounts.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.currency})
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {a.openPositions} open positions · {a.totalDeals} deals imported
                  </p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Live positions */}
      {overview.positions.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Live positions ({overview.positions.length}) — floating P&L and exposure basis labeled
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-1.5 pr-3">Ticket</th>
                    <th className="py-1.5 pr-3">Symbol</th>
                    <th className="py-1.5 pr-3">Dir</th>
                    <th className="py-1.5 pr-3">Lots</th>
                    <th className="py-1.5 pr-3">Entry</th>
                    <th className="py-1.5 pr-3">Current</th>
                    <th className="py-1.5 pr-3">SL</th>
                    <th className="py-1.5 pr-3">TP</th>
                    <th className="py-1.5 pr-3">Floating P&L</th>
                    <th className="py-1.5 pr-3">Exposure</th>
                    <th className="py-1.5 pr-3">Basis</th>
                    <th className="py-1">Freshness</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.positions.map((p) => (
                    <tr key={p.ticket} className="border-b last:border-b-0">
                      <td className="py-1.5 pr-3 font-mono text-xs">{p.ticket}</td>
                      <td className="py-1.5 pr-3 font-medium">{p.symbol}</td>
                      <td className="py-1.5 pr-3">{p.direction === "LONG" ? "BUY" : "SELL"}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{p.volumeLots}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{p.entryPrice}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{p.currentPrice ?? "—"}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{p.stopLoss ?? "—"}</td>
                      <td className="py-1.5 pr-3 tabular-nums">{p.takeProfit ?? "—"}</td>
                      <td className={`py-1.5 pr-3 tabular-nums ${pnlClass(p.profit)}`}>
                        {money(p.profit, accountCurrency)}
                      </td>
                      <td className="py-1.5 pr-3 tabular-nums">
                        {p.riskAmount != null
                          ? `${money(p.riskAmount, accountCurrency)}${p.riskPercent != null ? ` (${p.riskPercent.toFixed(2)}%)` : ""}`
                          : "—"}
                      </td>
                      <td className="py-1.5 pr-3 text-[10px] text-muted-foreground">
                        {p.riskBasis ?? "—"}
                      </td>
                      <td className="py-1">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${freshBadge(p.freshness)}`}
                        >
                          {p.freshness.label}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Exposure = accrued floating loss + swap (conservative); exact SL-distance risk is
              computed in the Risk Center when broker specs allow.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {/* History + specs + quotes */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">History import</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {overview.dealStats ? (
              <>
                <p>
                  <span className="text-muted-foreground">Deals imported:</span>{" "}
                  <strong className="tabular-nums">{overview.dealStats.total}</strong>
                </p>
                <p className="text-xs text-muted-foreground">
                  {overview.dealStats.first
                    ? `range ${new Date(overview.dealStats.first).toLocaleDateString()} → ${new Date(overview.dealStats.last as string).toLocaleDateString()}`
                    : "no deals yet"}{" "}
                  · status {overview.dealStats.importStatus}
                </p>
              </>
            ) : (
              <p className="text-muted-foreground">No accounts yet.</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Symbol specifications</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <p>
              <span className="text-muted-foreground">Valid specs (broker-specific):</span>{" "}
              <strong className="tabular-nums">{overview.specsCount}</strong>
            </p>
            <p className="text-xs text-muted-foreground">
              Invalid updates never replace a valid contract specification; changes are versioned.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Latest quotes</CardTitle>
          </CardHeader>
          <CardContent>
            {overview.quotes.length === 0 ? (
              <p className="text-sm text-muted-foreground">No quotes yet.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {overview.quotes.slice(0, 8).map((q) => (
                  <li key={q.symbol} className="flex items-center justify-between gap-2">
                    <span className="font-medium">{q.symbol}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {q.bid ?? "—"} / {q.ask ?? "—"}
                    </span>
                    <span className={`rounded border px-1 text-[9px] ${freshBadge(q.freshness)}`}>
                      {q.freshness.freshness}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Sync sessions / errors */}
      {active && active.recentSessions.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent sync sessions</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-1 pr-2">Kind</th>
                    <th className="py-1 pr-2">Status</th>
                    <th className="py-1 pr-2">Started</th>
                    <th className="py-1 pr-2">Duration</th>
                    <th className="py-1">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {active.recentSessions.map((s) => (
                    <tr key={s.id} className="border-b last:border-b-0">
                      <td className="py-1 pr-2">{s.kind}</td>
                      <td
                        className={`py-1 pr-2 ${s.status === "SUCCESS" ? "text-emerald-600 dark:text-emerald-400" : s.status === "FAILED" ? "text-destructive" : "text-amber-600 dark:text-amber-400"}`}
                      >
                        {s.status}
                      </td>
                      <td className="py-1 pr-2">{new Date(s.startedAt).toLocaleTimeString()}</td>
                      <td className="py-1 pr-2 tabular-nums">
                        {s.durationMs != null ? `${s.durationMs}ms` : "—"}
                      </td>
                      <td className="py-1 text-muted-foreground">
                        {s.error ??
                          (s.stats
                            ? Object.entries(s.stats)
                                .filter(([, v]) => v > 0)
                                .map(([k, v]) => `${k}:${v}`)
                                .join(", ")
                            : "—")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
