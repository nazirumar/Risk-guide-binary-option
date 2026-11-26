"use client";

/**
 * Phase 11 — Backtest Builder (spec §6). The full configuration is validated
 * and executed SERVER-side; the client only edits fields. Every run freezes an
 * immutable config snapshot (§17).
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createBacktestRunAction,
  listDatasetsAction,
  listStrategiesAction,
} from "@/server/actions/backtesting";
import { TIMEFRAMES, type Timeframe } from "@/lib/backtesting/types";

interface StrategyInfo {
  key: string;
  name: string;
  description: string;
  version: string;
  defaultParams: Record<string, unknown>;
}
interface DatasetRow {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  candleCount: number;
  fromDate: string | null;
  toDate: string | null;
}

export function BacktestBuilderClient() {
  const router = useRouter();
  const [strategies, setStrategies] = useState<StrategyInfo[]>([]);
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [name, setName] = useState("");
  const [datasetId, setDatasetId] = useState("");
  const [symbol, setSymbol] = useState("EURUSD");
  const [timeframe, setTimeframe] = useState<Timeframe>("M15");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [startingBalance, setStartingBalance] = useState("10000");
  const [riskPercent, setRiskPercent] = useState("1");
  const [sizingMethod, setSizingMethod] = useState("PERCENT_BALANCE");
  const [sizingValue, setSizingValue] = useState("0.01");
  const [strategyKey, setStrategyKey] = useState("ma-trend");
  const [direction, setDirection] = useState("BOTH");
  const [paramsText, setParamsText] = useState("{}");
  const [spreadModel, setSpreadModel] = useState("FIXED");
  const [fixedSpreadPoints, setFixedSpreadPoints] = useState("10");
  const [slippageModel, setSlippageModel] = useState("FIXED_PIPS");
  const [slippageValue, setSlippageValue] = useState("0.5");
  const [commissionModel, setCommissionModel] = useState("PER_LOT_ROUND_TRIP");
  const [commissionValue, setCommissionValue] = useState("7");
  const [maxDailyLoss, setMaxDailyLoss] = useState("5");
  const [maxDrawdown, setMaxDrawdown] = useState("25");
  const [maxConcurrent, setMaxConcurrent] = useState("3");
  const [maxTradesPerDay, setMaxTradesPerDay] = useState("20");
  const [sessionStart, setSessionStart] = useState("");
  const [sessionEnd, setSessionEnd] = useState("");
  const [newsBlackout, setNewsBlackout] = useState("0");

  const load = useCallback(async () => {
    const [s, d] = await Promise.all([listStrategiesAction(), listDatasetsAction()]);
    if (s.ok) setStrategies(s.strategies);
    if (d.ok) {
      setDatasets(d.datasets as DatasetRow[]);
      if ((d.datasets as DatasetRow[]).length > 0 && !datasetId) {
        const first = d.datasets[0] as DatasetRow;
        setDatasetId(first.id);
        setSymbol(first.symbol);
        setTimeframe(first.timeframe as Timeframe);
        if (first.fromDate) setStartDate(first.fromDate.slice(0, 10));
        if (first.toDate) setEndDate(first.toDate.slice(0, 10));
      }
    }
  }, [datasetId]);

  useEffect(() => {
    void load();
  }, []);

  const onStrategyChange = (key: string) => {
    setStrategyKey(key);
    const s = strategies.find((x) => x.key === key);
    setParamsText(s ? JSON.stringify(s.defaultParams, null, 2) : "{}");
  };

  const run = () =>
    startTransition(async () => {
      let params: Record<string, unknown> = {};
      try {
        params = JSON.parse(paramsText) as Record<string, unknown>;
      } catch {
        setMessage("Strategy parameters must be valid JSON.");
        return;
      }
      const config = {
        market: { symbol, timeframe, datasetId, startDate, endDate },
        account: {
          startingBalance: Number(startingBalance) || 10000,
          currency: "USD",
          leverage: 100,
          riskPercentPerTrade: Number(riskPercent) || 1,
        },
        strategy: {
          key: strategyKey,
          version: strategies.find((s) => s.key === strategyKey)?.version ?? "1.0.0",
          params,
          direction,
        },
        execution: {
          spreadModel,
          fixedSpreadPoints: Number(fixedSpreadPoints) || 0,
          slippageModel,
          slippageValue: Number(slippageValue) || 0,
          commissionModel,
          commissionValue: Number(commissionValue) || 0,
          swapLongAnnualPercent: 0,
          swapShortAnnualPercent: 0,
        },
        risk: {
          sizingMethod,
          sizingValue: Number(sizingValue) || 0.01,
          maxOpenRiskPercent: 6,
          maxDailyLossPercent: Number(maxDailyLoss) || 0,
          maxDrawdownPercent: Number(maxDrawdown) || 0,
          maxConcurrentPositions: Number(maxConcurrent) || 1,
          maxTradesPerDay: Number(maxTradesPerDay) || 1,
          maxConsecutiveLosses: 0,
          maxMarginUtilizationPercent: 80,
          maxExposurePercent: 0,
        },
        filters: {
          sessionStartUtc: sessionStart,
          sessionEndUtc: sessionEnd,
          weekdays: [],
          newsBlackoutMinutes: Number(newsBlackout) || 0,
          minAtrPercent: null,
          maxAtrPercent: null,
        },
      };
      const res = await createBacktestRunAction({
        name: name || `${strategyKey} ${symbol} ${timeframe}`,
        config,
      });
      setMessage(res.message);
      if (res.ok && res.runId) {
        router.push(`/app/forex-backtesting/results/${res.runId}`);
      }
    });

  const selected = datasets.find((d) => d.id === datasetId);

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold">Backtest Builder</h1>
        <nav className="ml-auto flex flex-wrap gap-3 text-sm">
          <Link className="text-primary underline" href="/app/forex-backtesting">
            Lab
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/data">
            Data center
          </Link>
          <Link className="text-primary underline" href="/app/forex-backtesting/history">
            History
          </Link>
        </nav>
      </div>
      {message && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          {message}
        </div>
      )}
      {datasets.length === 0 && (
        <Card>
          <CardContent className="py-4 text-sm">
            No datasets yet —{" "}
            <Link className="text-primary underline" href="/app/forex-backtesting/data">
              import historical data first
            </Link>
            .
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Market</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div>
              <Label className="text-xs">Run name</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="EMA cross EURUSD M15"
              />
            </div>
            <div>
              <Label className="text-xs">Dataset</Label>
              <select
                aria-label="Dataset"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={datasetId}
                onChange={(e) => {
                  setDatasetId(e.target.value);
                  const d = datasets.find((x) => x.id === e.target.value);
                  if (d) {
                    setSymbol(d.symbol);
                    setTimeframe(d.timeframe as Timeframe);
                    if (d.fromDate) setStartDate(d.fromDate.slice(0, 10));
                    if (d.toDate) setEndDate(d.toDate.slice(0, 10));
                  }
                }}
              >
                {datasets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.symbol} {d.timeframe})
                  </option>
                ))}
              </select>
              {selected && (
                <p className="text-xs text-muted-foreground">
                  {selected.candleCount.toLocaleString()} candles ·{" "}
                  {selected.fromDate?.slice(0, 10)} → {selected.toDate?.slice(0, 10)}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <div className="flex-1">
                <Label className="text-xs">Start date</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <div className="flex-1">
                <Label className="text-xs">End date</Label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              Account & risk (backtest-isolated — never touches live settings)
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-sm">
            <div>
              <Label className="text-xs">Starting balance</Label>
              <Input value={startingBalance} onChange={(e) => setStartingBalance(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Risk % per trade</Label>
              <Input value={riskPercent} onChange={(e) => setRiskPercent(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Sizing method</Label>
              <select
                aria-label="Sizing method"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={sizingMethod}
                onChange={(e) => setSizingMethod(e.target.value)}
              >
                {["FIXED_LOT", "FIXED_CASH", "PERCENT_BALANCE", "PERCENT_EQUITY"].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Sizing value (lot / cash)</Label>
              <Input value={sizingValue} onChange={(e) => setSizingValue(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Max daily loss %</Label>
              <Input value={maxDailyLoss} onChange={(e) => setMaxDailyLoss(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Max drawdown %</Label>
              <Input value={maxDrawdown} onChange={(e) => setMaxDrawdown(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Max concurrent</Label>
              <Input value={maxConcurrent} onChange={(e) => setMaxConcurrent(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Max trades / day</Label>
              <Input value={maxTradesPerDay} onChange={(e) => setMaxTradesPerDay(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Session start UTC</Label>
              <Input
                value={sessionStart}
                placeholder="07:00"
                onChange={(e) => setSessionStart(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Session end UTC</Label>
              <Input
                value={sessionEnd}
                placeholder="17:00"
                onChange={(e) => setSessionEnd(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">News blackout (min)</Label>
              <Input value={newsBlackout} onChange={(e) => setNewsBlackout(e.target.value)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Strategy</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div>
              <Label className="text-xs">Strategy</Label>
              <select
                aria-label="Strategy"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={strategyKey}
                onChange={(e) => onStrategyChange(e.target.value)}
              >
                {strategies.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.name} (v{s.version})
                  </option>
                ))}
              </select>
              {strategies.find((s) => s.key === strategyKey)?.description && (
                <p className="text-xs text-muted-foreground">
                  {strategies.find((s) => s.key === strategyKey)!.description}
                </p>
              )}
            </div>
            <div>
              <Label className="text-xs">Direction</Label>
              <select
                aria-label="Direction"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={direction}
                onChange={(e) => setDirection(e.target.value)}
              >
                {["BOTH", "LONG", "SHORT"].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Parameters (JSON, documented per strategy)</Label>
              <textarea
                aria-label="Strategy parameters"
                className="h-32 w-full rounded-md border border-input bg-transparent px-2 py-1 font-mono text-xs"
                value={paramsText}
                onChange={(e) => setParamsText(e.target.value)}
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              Execution assumptions (all disclosed with results)
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-sm">
            <div>
              <Label className="text-xs">Spread model</Label>
              <select
                aria-label="Spread model"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={spreadModel}
                onChange={(e) => setSpreadModel(e.target.value)}
              >
                {["FIXED", "HISTORICAL", "VARIABLE_ATR"].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Fixed spread (points)</Label>
              <Input
                value={fixedSpreadPoints}
                onChange={(e) => setFixedSpreadPoints(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Slippage model</Label>
              <select
                aria-label="Slippage model"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={slippageModel}
                onChange={(e) => setSlippageModel(e.target.value)}
              >
                {["NONE", "FIXED_PIPS", "SPREAD_AWARE", "VOLATILITY_ATR"].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Slippage value</Label>
              <Input value={slippageValue} onChange={(e) => setSlippageValue(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">Commission model</Label>
              <select
                aria-label="Commission model"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                value={commissionModel}
                onChange={(e) => setCommissionModel(e.target.value)}
              >
                {["NONE", "PER_LOT_ROUND_TRIP", "PER_SIDE_PER_LOT", "PERCENT_NOTIONAL"].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label className="text-xs">Commission value</Label>
              <Input value={commissionValue} onChange={(e) => setCommissionValue(e.target.value)} />
            </div>
          </CardContent>
        </Card>
      </div>

      <Button onClick={run} disabled={pending || datasets.length === 0}>
        Run backtest
      </Button>
      <p className="text-xs text-muted-foreground">
        Execution is chronological with no look-ahead; SL-before-TP is the conservative intrabar
        policy; results are computed server-side.
      </p>
    </div>
  );
}
