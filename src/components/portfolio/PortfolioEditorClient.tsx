"use client";

/**
 * Phase 14 — Portfolio editor (§2/§3/§4): strategy selection with FROZEN
 * versions, per-link config, allocation method + validation, portfolio risk,
 * conflict policy. Live allocation validation via the pure engine.
 */
import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listBuilderStrategiesAction } from "@/server/actions/strategy-builder";
import { createPortfolioAction } from "@/server/actions/portfolio";
import { computeAllocation, ALLOCATION_METHODS } from "@/lib/portfolio/allocation";
import { CONFLICT_POLICIES } from "@/lib/portfolio/combine";

interface StrategyRow {
  id: string;
  name: string;
  currentVersion: number;
  entryTimeframe: string;
  htfTimeframe: string | null;
  supportedInstruments: string[];
}

export function PortfolioEditorClient() {
  const [strategies, setStrategies] = useState<StrategyRow[]>([]);
  const [datasets, setDatasets] = useState<
    { id: string; name: string; symbol: string; timeframe: string; candleCount: number }[]
  >([]);
  const [name, setName] = useState("Research portfolio");
  const [description, setDescription] = useState("");
  const [instruments, setInstruments] = useState("EURUSD");
  const [startDate, setStartDate] = useState("2026-01-01");
  const [endDate, setEndDate] = useState("2026-06-01");
  const [method, setMethod] = useState<(typeof ALLOCATION_METHODS)[number]>("EQUAL");
  const [capital, setCapital] = useState(10000);
  const [policy, setPolicy] = useState<string>("ALL_SUBJECT_TO_RISK");
  const [selected, setSelected] = useState<
    Record<
      string,
      {
        strategyId: string;
        versionNumber: number;
        enabled: boolean;
        priority: number;
        riskPercentPerTrade: number;
        maxSimultaneousPositions: number;
        maxDailyTrades: number;
        fixedPercent: number | null;
        historicalVol: number | null;
        instruments: string;
      }
    >
  >({});
  const [risk, setRisk] = useState({
    maxOpenRiskPercent: 6,
    maxDailyLossPercent: 5,
    maxConcurrentPositions: 6,
    maxMarginUtilizationPercent: 80,
    leverage: 100,
    maxSymbolRiskPercent: 4,
    maxCurrencyRiskPercent: 6,
  });
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const list = await listBuilderStrategiesAction();
      if (list.ok) setStrategies((list.strategies as StrategyRow[]).filter((s) => s.id));
      const dash = await import("@/server/actions/research").then((m) =>
        m.researchDashboardAction(),
      );
      if (dash.ok) setDatasets(dash.datasets as typeof datasets);
    })();
  }, []);

  const toggle = (s: StrategyRow): void => {
    setSelected((prev) => {
      const next = { ...prev };
      if (next[s.id]) delete next[s.id];
      else
        next[s.id] = {
          strategyId: s.id,
          versionNumber: s.currentVersion,
          enabled: true,
          priority: 0,
          riskPercentPerTrade: 1,
          maxSimultaneousPositions: 2,
          maxDailyTrades: 10,
          fixedPercent: null,
          historicalVol: null,
          instruments: s.supportedInstruments.join(", "),
        };
      return next;
    });
  };

  const links = useMemo(
    () =>
      Object.values(selected).map((l) => ({
        strategyId: l.strategyId,
        enabled: l.enabled,
        fixedPercent: l.fixedPercent,
        riskPercentPerTrade: l.riskPercentPerTrade,
        historicalVol: l.historicalVol,
        priority: l.priority,
      })),
    [selected],
  );

  const alloc = useMemo(
    () => computeAllocation({ method, capital, maxTotalPercent: 100, links }),
    [method, capital, links],
  );
  const allocErrors = alloc.issues.filter((i) => i.severity === "ERROR");

  const save = async (): Promise<void> => {
    setBusy(true);
    const payload = {
      name,
      description,
      supportedInstruments: instruments
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      timeframes: [
        ...new Set(
          Object.values(selected).flatMap((l) => {
            const s = strategies.find((x) => x.id === l.strategyId);
            return s ? [s.entryTimeframe, ...(s.htfTimeframe ? [s.htfTimeframe] : [])] : [];
          }),
        ),
      ],
      startDate,
      endDate,
      allocationMethod: method,
      allocation: { capital, maxTotalPercent: 100, links },
      risk,
      simSettings: { policy },
      links: Object.values(selected).map((l) => ({
        strategyId: l.strategyId,
        versionNumber: l.versionNumber,
        enabled: l.enabled,
        priority: l.priority,
        riskPercentPerTrade: l.riskPercentPerTrade,
        maxSimultaneousPositions: l.maxSimultaneousPositions,
        maxDailyTrades: l.maxDailyTrades,
        allocationPercent:
          alloc.allocations.find((a) => a.strategyId === l.strategyId)?.weightPercent ?? 0,
        instruments: l.instruments
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        allowedRegimes: [],
      })),
    };
    const res = await createPortfolioAction(payload);
    setBusy(false);
    if (res.ok) window.location.assign(`/app/forex-strategy-portfolio/${res.portfolioId}`);
    else setMessage(res.message);
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">New research portfolio</h1>
        <a className="ml-auto text-sm text-primary underline" href="/app/forex-strategy-portfolio">
          ← Library
        </a>
      </div>
      {message && (
        <div className="rounded-md border border-red-600/40 bg-red-600/5 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Composition</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="grid gap-2 md:grid-cols-2">
                <div>
                  <Label className="text-xs">Name</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Description</Label>
                  <Input value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Instruments</Label>
                  <Input value={instruments} onChange={(e) => setInstruments(e.target.value)} />
                </div>
                <div className="flex gap-2">
                  <div>
                    <Label className="text-xs">From</Label>
                    <Input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label className="text-xs">To</Label>
                    <Input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                    />
                  </div>
                </div>
              </div>
              <p className="text-[10px] text-muted-foreground">
                Each strategy is added at its CURRENT version — the version is FROZEN into the
                portfolio (§2). Later strategy edits create new versions and never alter this
                portfolio.
              </p>
              <div className="grid gap-2 md:grid-cols-2">
                {strategies.map((s) => (
                  <div
                    key={s.id}
                    className={`rounded-md border p-2 text-xs ${selected[s.id] ? "border-primary" : "border-border/60"}`}
                  >
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(selected[s.id])}
                        onChange={() => toggle(s)}
                        aria-label={`Select ${s.name}`}
                      />
                      <span className="font-semibold">{s.name}</span>
                      <span className="text-[10px] text-muted-foreground">
                        v{s.currentVersion} · {s.entryTimeframe}
                        {s.htfTimeframe ? ` + ${s.htfTimeframe}` : ""}
                      </span>
                    </label>
                    {selected[s.id] && (
                      <div className="mt-1 grid grid-cols-3 gap-1">
                        <div>
                          <Label className="text-[10px]">Risk %/trade</Label>
                          <Input
                            className="h-7 text-xs"
                            type="number"
                            step="0.1"
                            value={selected[s.id].riskPercentPerTrade}
                            onChange={(e) =>
                              setSelected((p) => ({
                                ...p,
                                [s.id]: { ...p[s.id], riskPercentPerTrade: Number(e.target.value) },
                              }))
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-[10px]">Max positions</Label>
                          <Input
                            className="h-7 text-xs"
                            type="number"
                            value={selected[s.id].maxSimultaneousPositions}
                            onChange={(e) =>
                              setSelected((p) => ({
                                ...p,
                                [s.id]: {
                                  ...p[s.id],
                                  maxSimultaneousPositions: Number(e.target.value),
                                },
                              }))
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-[10px]">Max daily trades</Label>
                          <Input
                            className="h-7 text-xs"
                            type="number"
                            value={selected[s.id].maxDailyTrades}
                            onChange={(e) =>
                              setSelected((p) => ({
                                ...p,
                                [s.id]: { ...p[s.id], maxDailyTrades: Number(e.target.value) },
                              }))
                            }
                          />
                        </div>
                        <div>
                          <Label className="text-[10px]">Priority</Label>
                          <Input
                            className="h-7 text-xs"
                            type="number"
                            value={selected[s.id].priority}
                            onChange={(e) =>
                              setSelected((p) => ({
                                ...p,
                                [s.id]: { ...p[s.id], priority: Number(e.target.value) },
                              }))
                            }
                          />
                        </div>
                        {(method === "FIXED" || method === "CUSTOM") && (
                          <div>
                            <Label className="text-[10px]">Fixed %</Label>
                            <Input
                              className="h-7 text-xs"
                              type="number"
                              value={selected[s.id].fixedPercent ?? ""}
                              onChange={(e) =>
                                setSelected((p) => ({
                                  ...p,
                                  [s.id]: {
                                    ...p[s.id],
                                    fixedPercent:
                                      e.target.value === "" ? null : Number(e.target.value),
                                  },
                                }))
                              }
                            />
                          </div>
                        )}
                        {method === "VOL_ADJUSTED" && (
                          <div>
                            <Label className="text-[10px]">Hist. volatility</Label>
                            <Input
                              className="h-7 text-xs"
                              type="number"
                              step="0.1"
                              value={selected[s.id].historicalVol ?? ""}
                              onChange={(e) =>
                                setSelected((p) => ({
                                  ...p,
                                  [s.id]: {
                                    ...p[s.id],
                                    historicalVol:
                                      e.target.value === "" ? null : Number(e.target.value),
                                  },
                                }))
                              }
                            />
                          </div>
                        )}
                        <div className="col-span-3">
                          <Label className="text-[10px]">Allowed instruments (comma-sep)</Label>
                          <Input
                            className="h-7 text-xs"
                            value={selected[s.id].instruments}
                            onChange={(e) =>
                              setSelected((p) => ({
                                ...p,
                                [s.id]: { ...p[s.id], instruments: e.target.value },
                              }))
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {strategies.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    No saved builder strategies yet — create some in the Strategy Builder first.
                  </p>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Portfolio risk &amp; conflicts (§5/§12)</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm md:grid-cols-4">
              {(
                [
                  ["maxOpenRiskPercent", "Max open risk %"],
                  ["maxDailyLossPercent", "Max daily loss %"],
                  ["maxConcurrentPositions", "Max positions"],
                  ["maxMarginUtilizationPercent", "Max margin %"],
                  ["leverage", "Leverage"],
                  ["maxSymbolRiskPercent", "Max symbol risk %"],
                  ["maxCurrencyRiskPercent", "Max currency risk %"],
                ] as const
              ).map(([k, label]) => (
                <div key={k}>
                  <Label className="text-xs">{label}</Label>
                  <Input
                    type="number"
                    value={risk[k]}
                    onChange={(e) => setRisk({ ...risk, [k]: Number(e.target.value) })}
                  />
                </div>
              ))}
              <div>
                <Label className="text-xs">Conflict policy</Label>
                <select
                  aria-label="Conflict policy"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={policy}
                  onChange={(e) => setPolicy(e.target.value)}
                >
                  {CONFLICT_POLICIES.map((p) => (
                    <option key={p} value={p}>
                      {p.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Allocation (§4)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div>
                <Label className="text-xs">Method</Label>
                <select
                  aria-label="Allocation method"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as typeof method)}
                >
                  {ALLOCATION_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-xs">Research capital</Label>
                <Input
                  type="number"
                  value={capital}
                  onChange={(e) => setCapital(Number(e.target.value))}
                />
              </div>
              <div className="rounded-md border border-border/60 p-2 text-xs">
                {alloc.allocations.map((a) => {
                  const name2 = strategies.find((s) => s.id === a.strategyId)?.name ?? a.strategyId;
                  return (
                    <p key={a.strategyId}>
                      {name2}: <b>{a.weightPercent}%</b> = {a.capital.toLocaleString()}
                    </p>
                  );
                })}
                <p className="mt-1 text-muted-foreground">
                  Allocated {alloc.allocatedPercent}% · unallocated {alloc.unallocatedPercent}%
                </p>
                {alloc.issues.map((i, k) => (
                  <p key={k} className={i.severity === "ERROR" ? "text-red-600" : "text-amber-600"}>
                    {i.message}
                  </p>
                ))}
              </div>
              <p className="text-[10px] text-muted-foreground">
                Allocation is RESEARCH capital for simulation — not broker capital (§4). Position
                sizing uses the Phase 3 engine through the simulator.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="space-y-2 py-3 text-sm">
              <Button
                className="w-full"
                onClick={() => void save()}
                disabled={busy || allocErrors.length > 0 || Object.keys(selected).length === 0}
              >
                Create portfolio
              </Button>
              {allocErrors.length > 0 && (
                <p className="text-xs text-red-600">Fix allocation errors first.</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">Datasets</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              {datasets.slice(0, 5).map((d) => (
                <p key={d.id}>
                  {d.name} ({d.symbol} {d.timeframe}, {d.candleCount} candles)
                </p>
              ))}
              <p className="mt-1">The dataset is chosen at simulation time on the dashboard.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
