"use client";

/**
 * Phase 16 — Market Data Health Center (§16) + provider settings (§17).
 * Tabs: Overview · Providers · Instruments · Historical Data · Alerts · Import.
 * Secrets are never rendered — only "env key is set" presence (§17/§19).
 */
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  marketDataOverviewAction,
  saveProviderSettingsAction,
  testProviderConnectionAction,
  upsertSymbolMappingAction,
  deleteSymbolMappingAction,
  previewCsvImportAction,
  commitCsvImportAction,
  resolveMarketDataAlertAction,
  divergenceCheckAction,
  exportCandlesAction,
} from "@/server/actions/market-data";

type Overview = Awaited<ReturnType<typeof marketDataOverviewAction>>;
type TestRes = Awaited<ReturnType<typeof testProviderConnectionAction>>;

const FRESHNESS_COLOR: Record<string, string> = {
  LIVE: "text-emerald-600",
  FRESH: "text-emerald-600",
  DELAYED: "text-amber-600",
  STALE: "text-orange-600",
  DISCONNECTED: "text-red-600",
  UNKNOWN: "text-muted-foreground",
};

export function MarketDataClient() {
  const [data, setData] = useState<Overview | null>(null);
  const [tab, setTab] = useState<
    "overview" | "providers" | "instruments" | "history" | "alerts" | "import"
  >("overview");
  const [message, setMessage] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestRes | undefined>>({});
  // CSV import state
  const [csvSymbol, setCsvSymbol] = useState("EURUSD");
  const [csvTf, setCsvTf] = useState("M5");
  const [csvText, setCsvText] = useState("");
  const [csvPreview, setCsvPreview] = useState<Awaited<
    ReturnType<typeof previewCsvImportAction>
  > | null>(null);
  // mapping form
  const [mapSymbol, setMapSymbol] = useState("");
  const [mapProvider, setMapProvider] = useState("mt5");
  const [mapBroker, setMapBroker] = useState("");

  const load = useCallback(async () => {
    setData(await marketDataOverviewAction());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return <div className="p-6 text-sm">Loading market data health…</div>;
  if (!data.ok)
    return <div className="p-6 text-sm text-red-600">{"health center unavailable"}</div>;

  const testProvider = async (id: string): Promise<void> => {
    const res = await testProviderConnectionAction({ providerId: id });
    setTests((t) => ({ ...t, [id]: res }));
    void load();
  };

  const runDivergence = async (canonical: string): Promise<void> => {
    const res = await divergenceCheckAction({ canonical });
    setMessage(res.message);
  };

  const runExport = async (canonical: string, tf: string): Promise<void> => {
    const res = await exportCandlesAction({ canonical, timeframe: tf });
    if (res.ok) {
      const blob = new Blob([res.csv], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${canonical}_${tf}_export.csv`;
      a.click();
      setMessage(`${res.message} — download started.`);
    } else setMessage(res.message);
  };

  const previewCsv = async (): Promise<void> => {
    setCsvPreview(null);
    const res = await previewCsvImportAction({ symbol: csvSymbol, timeframe: csvTf, csvText });
    setCsvPreview(res);
  };

  const commitCsv = async (): Promise<void> => {
    const res = await commitCsvImportAction({ symbol: csvSymbol, timeframe: csvTf, csvText });
    setMessage(res.message);
    if (res.ok) {
      setCsvPreview(null);
      void load();
    }
  };

  const addMapping = async (): Promise<void> => {
    const res = await upsertSymbolMappingAction({
      providerId: mapProvider,
      providerSymbol: mapSymbol,
      broker: mapBroker || null,
      canonical: null,
    });
    setMessage(res.message);
    void load();
  };

  const TABS = ["overview", "providers", "instruments", "history", "alerts", "import"] as const;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Market data health center</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/dashboard">
          ← Dashboard
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      <nav className="flex flex-wrap gap-2 text-sm">
        {TABS.map((t) => (
          <button
            key={t}
            className={`rounded-md border border-border px-3 py-1 capitalize ${tab === t ? "bg-primary text-primary-foreground" : "bg-transparent"}`}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </nav>

      {tab === "overview" && (
        <>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">
                Overview (§16) — {data.providers.filter((p) => p.enabled).length}/
                {data.providers.length} providers enabled
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 text-xs md:grid-cols-4">
              {data.providers.map((p) => (
                <div key={p.id} className="rounded-md border border-border p-2">
                  <p className="font-semibold">{p.name}</p>
                  <p className={FRESHNESS_COLOR[p.freshness]}>
                    feed: {p.freshness}
                    {p.health?.connected === false ? " · disconnected" : ""}
                  </p>
                  <p className="text-muted-foreground">
                    {p.enabled ? `enabled · priority ${p.priority}` : "disabled"}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">
                Coverage — {data.coverage.length} instrument(s) in the unified store
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs">
              {data.coverage.length === 0 && (
                <p className="text-muted-foreground">
                  No candles persisted yet — import CSV below or let the worker sync.
                </p>
              )}
              {data.coverage.map((c) => (
                <div
                  key={c.canonical}
                  className="flex flex-wrap items-baseline gap-2 border-b border-border/50 py-1"
                >
                  <b className="font-mono">{c.canonical}</b>
                  {c.timeframes.map((tf) => (
                    <span key={tf.timeframe} className="rounded border border-border px-1">
                      {tf.timeframe}: {tf.candles} candles ({tf.from} → {tf.to},{" "}
                      {tf.providers.join("+")})
                    </span>
                  ))}
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}

      {tab === "providers" && (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.providers.map((p) => (
            <Card key={p.id}>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  {p.name}{" "}
                  <span className="text-[10px] rounded border border-border px-1">{p.type}</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-xs">
                <p>
                  Status:{" "}
                  <b className={p.enabled ? "text-emerald-600" : "text-muted-foreground"}>
                    {p.enabled ? "enabled" : "disabled"}
                  </b>{" "}
                  · priority {p.priority} · runtime {p.runtime}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Capabilities (verified only): {p.capabilities.join(", ")}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Timeframes: {p.supportedTimeframes.join(" ")} · symbols:{" "}
                  {p.supportedSymbols.join(", ")}
                </p>
                {p.rateLimit && (
                  <p className="text-[11px] text-amber-600">
                    Rate limit: {p.rateLimit.requestsPerMinute}/min
                    {p.rateLimit.requestsPerDay ? ` · ${p.rateLimit.requestsPerDay}/day` : ""}
                  </p>
                )}
                <p className="text-[11px] text-muted-foreground">
                  Credentials:{" "}
                  {p.requiresCredentials
                    ? p.credentialsConfigured.every((c) => c.set)
                      ? "configured (presence only — values never leave the server)"
                      : `missing env key(s): ${p.credentialsConfigured
                          .filter((c) => !c.set)
                          .map((c) => c.key)
                          .join(", ")}`
                    : "none required"}
                </p>
                {p.health && (
                  <p>
                    Health: connected <b>{String(p.health.connected)}</b> · latency{" "}
                    {p.health.latencyMs ?? "—"}ms · {p.health.requestsToday} req today · last
                    success {p.health.lastSuccessAt?.slice(0, 16).replace("T", " ") ?? "—"}
                    {p.health.lastError ? (
                      <span className="text-red-600">
                        {" "}
                        · last error: {p.health.lastError.slice(0, 120)}
                      </span>
                    ) : null}
                  </p>
                )}
                <div className="flex gap-1 pt-1">
                  <Button size="sm" variant="outline" onClick={() => void testProvider(p.id)}>
                    Test connection
                  </Button>
                </div>
                {(() => {
                  const t = tests[p.id];
                  if (!t) return null;
                  if (!t.ok) return <p className="text-[11px] text-red-600">{t.message}</p>;
                  return (
                    <p
                      className={`text-[11px] ${t.connected ? "text-emerald-600" : "text-red-600"}`}
                    >
                      {t.detail}
                    </p>
                  );
                })()}
              </CardContent>
            </Card>
          ))}
          <Card className="lg:col-span-2">
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">
                Registry settings (§17 — enable/priority; secrets stay in env)
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {data.providers.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-end gap-2 border-b border-border/50 pb-2"
                >
                  <b>{p.id}</b>
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      defaultChecked={p.enabled}
                      onChange={async (e) => {
                        const r = await saveProviderSettingsAction({
                          providerId: p.id,
                          enabled: e.target.checked,
                          priority: p.priority,
                          pollingMs: null,
                          failoverPolicy: null,
                          symbols: p.supportedSymbols,
                          timeframes: p.supportedTimeframes,
                        });
                        setMessage(r.message);
                        void load();
                      }}
                    />{" "}
                    enabled
                  </label>
                  <div>
                    <Label className="text-[10px]">Priority</Label>
                    <Input
                      className="h-8 w-16"
                      type="number"
                      min={1}
                      max={20}
                      defaultValue={p.priority}
                      onBlur={async (e) => {
                        const r = await saveProviderSettingsAction({
                          providerId: p.id,
                          enabled: p.enabled,
                          priority: Number(e.target.value),
                          pollingMs: null,
                          failoverPolicy: null,
                          symbols: p.supportedSymbols,
                          timeframes: p.supportedTimeframes,
                        });
                        setMessage(r.message);
                        void load();
                      }}
                    />
                  </div>
                </div>
              ))}
              <p className="text-[10px] text-muted-foreground">
                Failover policy defaults to PRIMARY_WITH_FALLBACK (§13). Provider credentials are
                env-only — this UI stores preferences, never secrets.
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "instruments" && (
        <>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">Canonical instruments (§6)</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto text-xs">
              <table className="w-full">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th>Symbol</th>
                    <th>Pip</th>
                    <th>Digits</th>
                    <th>Typical spread</th>
                    <th>Kind</th>
                  </tr>
                </thead>
                <tbody>
                  {data.instruments.map((s) => (
                    <tr key={s.symbol}>
                      <td className="font-mono font-semibold">{s.symbol}</td>
                      <td>{s.pipSize}</td>
                      <td>{s.digits}</td>
                      <td>{s.typicalSpreadPips}p</td>
                      <td>{s.kind}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">
                Symbol mappings ({data.mappings.length}) — validated against spec evidence
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <div className="flex flex-wrap items-end gap-1">
                <div>
                  <Label className="text-[10px]">Provider symbol</Label>
                  <Input
                    className="h-8 w-32"
                    value={mapSymbol}
                    onChange={(e) => setMapSymbol(e.target.value)}
                    placeholder="EURUSDm"
                  />
                </div>
                <div>
                  <Label className="text-[10px]">Provider</Label>
                  <select
                    aria-label="Provider"
                    className="flex h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                    value={mapProvider}
                    onChange={(e) => setMapProvider(e.target.value)}
                  >
                    {["mt5", "deriv", "twelvedata", "csv"].map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-[10px]">Broker</Label>
                  <Input
                    className="h-8 w-32"
                    value={mapBroker}
                    onChange={(e) => setMapBroker(e.target.value)}
                    placeholder="Exness"
                  />
                </div>
                <Button size="sm" variant="outline" onClick={() => void addMapping()}>
                  Add / re-validate
                </Button>
              </div>
              {data.mappings.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center gap-2 border-b border-border/50 py-1"
                >
                  <span className="font-mono">{m.providerSymbol}</span> → <b>{m.canonical}</b>
                  <span className="rounded border border-border px-1 text-[10px]">
                    {m.mappingStatus}
                  </span>
                  <span
                    className={`rounded px-1 text-[10px] ${m.validationStatus === "VALIDATED" ? "bg-emerald-600/10 text-emerald-700" : "bg-amber-600/10 text-amber-700"}`}
                  >
                    {m.validationStatus}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {m.providerId}
                    {m.broker ? ` · ${m.broker}` : ""}
                    {m.digits != null ? ` · digits ${m.digits}` : ""}
                  </span>
                  <button
                    className="ml-auto text-[10px] text-red-600 underline"
                    onClick={() =>
                      void (async () => {
                        const r = await deleteSymbolMappingAction({ id: m.id });
                        setMessage(r.message);
                        void load();
                      })()
                    }
                  >
                    delete
                  </button>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}

      {tab === "history" && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">Historical data (§10) — date ranges UTC</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto text-xs">
            {data.coverage.length === 0 && (
              <p className="text-muted-foreground">No historical data yet.</p>
            )}
            <table className="w-full">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th>Symbol</th>
                  <th>TF</th>
                  <th>Candles</th>
                  <th>Range</th>
                  <th>Providers</th>
                  <th>Export</th>
                </tr>
              </thead>
              <tbody>
                {data.coverage.flatMap((c) =>
                  c.timeframes.map((tf) => (
                    <tr key={`${c.canonical}-${tf.timeframe}`}>
                      <td className="font-mono">{c.canonical}</td>
                      <td>{tf.timeframe}</td>
                      <td>{tf.candles}</td>
                      <td>
                        {tf.from} → {tf.to}
                      </td>
                      <td>{tf.providers.join(", ")}</td>
                      <td>
                        <button
                          className="text-primary underline"
                          onClick={() => void runExport(c.canonical, tf.timeframe)}
                        >
                          CSV
                        </button>
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
            <p className="mt-2 text-[10px] text-muted-foreground">
              Import batches: {data.importBatches.length === 0 ? "none" : ""}
            </p>
            {data.importBatches.map((b) => (
              <p key={b.id}>
                {b.createdAt.slice(0, 16).replace("T", " ")} · {b.canonical} {b.timeframe} ·{" "}
                {b.status} · imported {b.importedCount}/{b.rowCount} ({b.duplicateCount} dup,{" "}
                {b.rejectedCount} rejected)
                {b.rangeStart ? ` · ${b.rangeStart} → {${b.rangeEnd}}` : ""}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {tab === "alerts" && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              Alerts (§16) — disconnects, stale data, divergence, mapping errors
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            {data.alerts.length === 0 && (
              <p className="text-muted-foreground">No unresolved alerts.</p>
            )}
            {data.alerts.map((a) => (
              <div key={a.id} className="flex items-center gap-2 border-b border-border/50 py-1">
                <span
                  className={`rounded px-1 text-[10px] ${a.severity === "CRITICAL" ? "bg-red-600/10 text-red-700" : "bg-amber-600/10 text-amber-700"}`}
                >
                  {a.severity}
                </span>
                <b>{a.kind.replace(/_/g, " ")}</b>
                <span className="text-muted-foreground">
                  {a.providerId ?? ""} {a.canonical ?? ""} — {a.message}
                </span>
                <button
                  className="ml-auto text-[10px] text-primary underline"
                  onClick={() =>
                    void (async () => {
                      const r = await resolveMarketDataAlertAction({ alertId: a.id });
                      setMessage(r.message);
                      void load();
                    })()
                  }
                >
                  resolve
                </button>
              </div>
            ))}
            <div className="pt-2">
              <Button size="sm" variant="outline" onClick={() => void runDivergence("EURUSD")}>
                Run divergence check (EURUSD)
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {tab === "import" && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm">
              CSV historical import (§5C/§10) — validate before commit
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <Label className="text-[10px]">Symbol</Label>
                <Input
                  className="h-8 w-28"
                  value={csvSymbol}
                  onChange={(e) => setCsvSymbol(e.target.value)}
                />
              </div>
              <div>
                <Label className="text-[10px]">Timeframe</Label>
                <Input
                  className="h-8 w-20"
                  value={csvTf}
                  onChange={(e) => setCsvTf(e.target.value)}
                  placeholder="M5"
                />
              </div>
              <Button size="sm" variant="outline" onClick={() => void previewCsv()}>
                Validate &amp; preview
              </Button>
              {csvPreview?.ok && csvPreview.importable && (
                <Button size="sm" onClick={() => void commitCsv()}>
                  Commit import
                </Button>
              )}
            </div>
            <textarea
              aria-label="CSV content"
              className="flex min-h-[120px] w-full rounded-md border border-input bg-transparent px-2 py-1 font-mono text-[11px]"
              placeholder={
                "time,open,high,low,close,volume\n2026-11-25 00:00,1.05500,1.05700,1.05400,1.05600,1234\n… UTC timestamps"
              }
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
            />
            {csvPreview && csvPreview.ok && (
              <div className="rounded-md border border-border p-2">
                <p>
                  Rows {csvPreview.rowCount} · candles {csvPreview.candleCount} · duplicates{" "}
                  {csvPreview.duplicateRows} · invalid ts {csvPreview.invalidTimestamps} · missing
                  cells {csvPreview.missingNumericCells} · quality{" "}
                  <b>{csvPreview.quality?.status ?? "—"}</b>
                </p>
                <p className={csvPreview.importable ? "text-emerald-600" : "text-red-600"}>
                  {csvPreview.importable
                    ? `IMPORTABLE (${csvPreview.canonical} ${csvPreview.timeframe})`
                    : `BLOCKED: ${csvPreview.blockers.join(" · ")}`}
                </p>
                <table className="mt-1 w-full">
                  <tbody>
                    {csvPreview.preview.slice(0, 5).map((c) => (
                      <tr key={c.time}>
                        <td className="pr-2 font-mono text-[10px]">{c.time}</td>
                        <td>O {c.open}</td>
                        <td>H {c.high}</td>
                        <td>L {c.low}</td>
                        <td>C {c.close}</td>
                        <td>V {c.volume ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-[10px] text-muted-foreground">
              Strict UTC parsing (ISO / YYYY/MM/DD / MT5 dots / epoch) · ≤20 MB · ≤500k rows ·
              duplicate + gap + OHLC integrity checks · nothing executes from the file.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
