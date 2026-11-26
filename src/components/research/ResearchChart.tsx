"use client";

/**
 * Phase 12 — ResearchChart: SVG candlestick workspace component (spec §3).
 * Pan (drag), zoom (wheel), crosshair, candle selection, OHLC legend, dark
 * theme, responsive width, and overlay layers: levels, zones, bands (sessions),
 * markers (entry/exit/SL/TP/signals), labels (structure), and drawing shapes.
 * Pure presentation — ALL analysis comes from the server engine.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface ChartLevel {
  price: number;
  label: string;
  color: string;
  dashed?: boolean;
}
export interface ChartZone {
  startTime: number;
  endTime: number;
  top: number;
  bottom: number;
  color: string;
  label?: string;
  opacity?: number;
}
export interface ChartMarker {
  time: number;
  price: number;
  kind: "ENTRY_LONG" | "ENTRY_SHORT" | "EXIT" | "SL" | "TP" | "SIGNAL";
  label?: string;
  color?: string;
}
export interface ChartLabel {
  time: number;
  price: number;
  text: string;
  color: string;
}
export interface ChartBand {
  startTime: number;
  endTime: number;
  color: string;
  opacity?: number;
  label?: string;
}
export interface ChartDrawing {
  id: string;
  kind: string;
  color: string;
  label?: string | null;
  visible: boolean;
  shape: Record<string, unknown>;
}
export interface ChartPoint {
  time: number;
  price: number;
}

export interface ResearchChartProps {
  candles: import("@/lib/backtesting/types").Candle[];
  height?: number;
  levels?: ChartLevel[];
  zones?: ChartZone[];
  markers?: ChartMarker[];
  labels?: ChartLabel[];
  bands?: ChartBand[];
  drawings?: ChartDrawing[];
  activeTool?: string | null;
  onCandleSelect?: (candle: import("@/lib/backtesting/types").Candle) => void;
  onDrawingComplete?: (kind: string, points: ChartPoint[]) => void;
  onDrawingDelete?: (id: string) => void;
  /** Shared visible range for multi-chart sync (§6). */
  visibleRange?: { start: number; end: number } | null;
  onVisibleRangeChange?: (range: { start: number; end: number }) => void;
  symbol?: string;
  title?: string;
}

const PADDING_LEFT = 8;
const PADDING_RIGHT = 62;
const PADDING_TOP = 20;
const PADDING_BOTTOM = 26;
const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

export function ResearchChart(props: ResearchChartProps) {
  const {
    candles,
    height = 380,
    levels = [],
    zones = [],
    markers = [],
    labels = [],
    bands = [],
    drawings = [],
    activeTool = null,
    onCandleSelect,
    onDrawingComplete,
    onDrawingDelete,
    visibleRange,
    onVisibleRangeChange,
    symbol = "",
    title,
  } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [width, setWidth] = useState(900);
  const [view, setView] = useState<{ start: number; end: number } | null>(null); // candle-index window
  const [crosshair, setCrosshair] = useState<{ x: number; y: number } | null>(null);
  const [hoverCandle, setHoverCandle] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [pendingPoints, setPendingPoints] = useState<ChartPoint[]>([]);
  const dragRef = useRef<{ x: number; startView: { start: number; end: number } } | null>(null);

  useEffect(() => {
    const el = svgRef.current?.parentElement;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 900;
      setWidth(Math.max(320, Math.floor(w)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // External range sync (MTF layouts share the visible window, §6).
  useEffect(() => {
    if (visibleRange) setView(visibleRange);
  }, [visibleRange?.start, visibleRange?.end]);

  const viewState = useMemo(() => {
    const total = candles.length;
    if (total === 0) return { start: 0, end: 0 };
    if (view)
      return {
        start: Math.max(0, Math.min(view.start, total - 2)),
        end: Math.max(view.start + 1, Math.min(view.end, total - 1)),
      };
    const visible = Math.min(total, 160);
    return { start: Math.max(0, total - visible), end: total - 1 };
  }, [candles.length, view]);

  const visible = candles.slice(viewState.start, viewState.end + 1);
  const plotW = width - PADDING_LEFT - PADDING_RIGHT;
  const plotH = height - PADDING_TOP - PADDING_BOTTOM;

  const priceBounds = useMemo(() => {
    if (visible.length === 0) return { lo: 0, hi: 1 };
    let lo = Infinity;
    let hi = -Infinity;
    for (const c of visible) {
      lo = Math.min(lo, c.low);
      hi = Math.max(hi, c.high);
    }
    for (const l of levels) {
      if (l.price > lo * 0.5 && l.price < hi * 2) {
        lo = Math.min(lo, l.price);
        hi = Math.max(hi, l.price);
      }
    }
    const pad = (hi - lo) * 0.06 || hi * 0.01 || 1;
    return { lo: lo - pad, hi: hi + pad };
  }, [visible, levels]);

  const xOfIndex = useCallback(
    (idx: number): number => {
      const span = Math.max(1, viewState.end - viewState.start);
      return PADDING_LEFT + ((idx - viewState.start) / span) * plotW + plotW / (span * 2);
    },
    [viewState, plotW],
  );

  const yOfPrice = useCallback(
    (price: number): number => {
      const { lo, hi } = priceBounds;
      return PADDING_TOP + ((hi - price) / (hi - lo || 1)) * plotH;
    },
    [priceBounds, plotH],
  );

  /** Map a timestamp to fractional candle-index (interpolated, clamped). */
  const indexOfTime = useCallback(
    (time: number): number => {
      if (candles.length === 0) return 0;
      if (time <= candles[0].time) return 0;
      if (time >= candles[candles.length - 1].time) return candles.length - 1;
      // Binary search for the surrounding pair, then interpolate.
      let lo = 0;
      let hi = candles.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (candles[mid].time <= time) lo = mid;
        else hi = mid;
      }
      const a = candles[lo];
      const b = candles[hi];
      const frac = b.time === a.time ? 0 : (time - a.time) / (b.time - a.time);
      return lo + frac;
    },
    [candles],
  );

  const priceAtY = useCallback(
    (y: number): number => {
      const { lo, hi } = priceBounds;
      return hi - ((y - PADDING_TOP) / plotH) * (hi - lo);
    },
    [priceBounds, plotH],
  );

  const eventPos = useCallback(
    (e: React.MouseEvent): { x: number; y: number; idx: number } | null => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || candles.length === 0) return null;
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const frac = (x - PADDING_LEFT) / plotW;
      const idx = Math.round(viewState.start + frac * (viewState.end - viewState.start));
      return { x, y, idx: Math.max(viewState.start, Math.min(viewState.end, idx)) };
    },
    [viewState, plotW, candles.length],
  );

  const onMouseDown = (e: React.MouseEvent): void => {
    if (activeTool) return; // tools capture clicks instead of panning
    dragRef.current = { x: e.clientX, startView: viewState };
  };
  const onMouseMove = (e: React.MouseEvent): void => {
    const pos = eventPos(e);
    if (!pos) return;
    setCrosshair({ x: pos.x, y: pos.y });
    setHoverCandle(pos.idx);
    if (dragRef.current && !activeTool) {
      const dx = e.clientX - dragRef.current.x;
      const span = dragRef.current.startView.end - dragRef.current.startView.start;
      const shift = Math.round((-dx / plotW) * span);
      const start = Math.max(
        0,
        Math.min(dragRef.current.startView.start + shift, candles.length - span - 1),
      );
      const next = { start, end: start + span };
      setView(next);
      onVisibleRangeChange?.(next);
    }
  };
  const onMouseUp = (): void => {
    dragRef.current = null;
  };
  const onWheel = (e: React.WheelEvent): void => {
    e.preventDefault();
    const pos = eventPos(e);
    if (!pos) return;
    const span = viewState.end - viewState.start;
    const factor = e.deltaY > 0 ? 1.2 : 1 / 1.2;
    const newSpan = Math.max(10, Math.min(candles.length - 1, Math.round(span * factor)));
    const anchorFrac = (pos.x - PADDING_LEFT) / plotW;
    const anchor = viewState.start + anchorFrac * span;
    const start = Math.max(
      0,
      Math.min(Math.round(anchor - anchorFrac * newSpan), candles.length - newSpan - 1),
    );
    const next = { start, end: start + newSpan };
    setView(next);
    onVisibleRangeChange?.(next);
  };
  const onClick = (e: React.MouseEvent): void => {
    const pos = eventPos(e);
    if (!pos) return;
    const candle = candles[pos.idx];
    if (!candle) return;
    if (activeTool && onDrawingComplete) {
      const point: ChartPoint = { time: candle.time, price: priceAtY(pos.y) };
      const points = [...pendingPoints, point];
      const needsTwo = activeTool !== "HLINE" && activeTool !== "VLINE" && activeTool !== "TEXT";
      if (!needsTwo || points.length === 2) {
        onDrawingComplete(activeTool, points);
        setPendingPoints([]);
      } else {
        setPendingPoints(points);
      }
      return;
    }
    setSelected(pos.idx);
    onCandleSelect?.(candle);
  };

  const candleW = Math.max(1.2, (plotW / Math.max(1, viewState.end - viewState.start + 1)) * 0.6);
  const candleAt = hoverCandle != null ? candles[hoverCandle] : null;
  const priceDigits = priceBounds.hi < 20 ? 5 : priceBounds.hi < 500 ? 3 : 2;

  const renderDrawing = (d: ChartDrawing): React.ReactNode => {
    if (!d.visible) return null;
    const s = d.shape as Record<string, unknown>;
    const pt = (p: unknown): ChartPoint => p as ChartPoint;
    const line = (a: ChartPoint, b: ChartPoint, key: string, dashed = false): React.ReactNode => (
      <line
        key={key}
        x1={xOfIndex(indexOfTime(a.time))}
        y1={yOfPrice(a.price)}
        x2={xOfIndex(indexOfTime(b.time))}
        y2={yOfPrice(b.price)}
        stroke={d.color}
        strokeWidth={1.4}
        strokeDasharray={dashed ? "4 3" : undefined}
      />
    );
    switch (d.kind) {
      case "HLINE": {
        const price = Number(s.price);
        return (
          <g key={d.id}>
            <line
              x1={PADDING_LEFT}
              x2={PADDING_LEFT + plotW}
              y1={yOfPrice(price)}
              y2={yOfPrice(price)}
              stroke={d.color}
              strokeWidth={1.2}
            />
            <text
              x={PADDING_LEFT + plotW - 4}
              y={yOfPrice(price) - 3}
              fill={d.color}
              fontSize={9}
              textAnchor="end"
            >
              {d.label ?? price.toFixed(priceDigits)}
            </text>
          </g>
        );
      }
      case "VLINE": {
        const x = xOfIndex(indexOfTime(Number(s.time)));
        return (
          <line
            key={d.id}
            x1={x}
            x2={x}
            y1={PADDING_TOP}
            y2={PADDING_TOP + plotH}
            stroke={d.color}
            strokeWidth={1.2}
          />
        );
      }
      case "TRENDLINE":
        return line(pt(s.a), pt(s.b), d.id);
      case "RAY": {
        const a = pt(s.a);
        const b = pt(s.b);
        const x1 = xOfIndex(indexOfTime(a.time));
        const y1 = yOfPrice(a.price);
        const x2 = xOfIndex(indexOfTime(b.time));
        const y2 = yOfPrice(b.price);
        const farX = PADDING_LEFT + plotW;
        const slope = x2 !== x1 ? (y2 - y1) / (x2 - x1) : 0;
        return (
          <line
            key={d.id}
            x1={x1}
            y1={y1}
            x2={farX}
            y2={y1 + slope * (farX - x1)}
            stroke={d.color}
            strokeWidth={1.4}
          />
        );
      }
      case "RECT":
      case "ZONE": {
        const a = pt(s.a);
        const b = pt(s.b);
        const xA = xOfIndex(indexOfTime(a.time));
        const xB = xOfIndex(indexOfTime(b.time));
        const yA = yOfPrice(a.price);
        const yB = yOfPrice(b.price);
        return (
          <g key={d.id}>
            <rect
              x={Math.min(xA, xB)}
              y={Math.min(yA, yB)}
              width={Math.abs(xB - xA)}
              height={Math.abs(yB - yA)}
              fill={d.color}
              fillOpacity={0.12}
              stroke={d.color}
              strokeWidth={1}
            />
          </g>
        );
      }
      case "TEXT": {
        const at = pt(s.at);
        return (
          <text
            key={d.id}
            x={xOfIndex(indexOfTime(at.time))}
            y={yOfPrice(at.price)}
            fill={d.color}
            fontSize={11}
          >
            {d.label ?? String(s.text ?? "")}
          </text>
        );
      }
      case "ARROW": {
        const a = pt(s.a);
        const b = pt(s.b);
        return (
          <g key={d.id}>
            {line(a, b, d.id)}
            <circle
              cx={xOfIndex(indexOfTime(b.time))}
              cy={yOfPrice(b.price)}
              r={3}
              fill={d.color}
            />
          </g>
        );
      }
      case "FIB_RETRACE":
      case "FIB_EXTEND": {
        const a = pt(s.a);
        const b = pt(s.b);
        const size = b.price - a.price;
        return (
          <g key={d.id}>
            {FIB_RATIOS.map((r) => {
              const price = a.price + size * r;
              return (
                <g key={r}>
                  <line
                    x1={PADDING_LEFT}
                    x2={PADDING_LEFT + plotW}
                    y1={yOfPrice(price)}
                    y2={yOfPrice(price)}
                    stroke={d.color}
                    strokeWidth={0.8}
                    strokeDasharray="3 3"
                    opacity={0.8}
                  />
                  <text
                    x={PADDING_LEFT + plotW - 4}
                    y={yOfPrice(price) - 2}
                    fill={d.color}
                    fontSize={8}
                    textAnchor="end"
                  >
                    {(r * 100).toFixed(1)}%
                  </text>
                </g>
              );
            })}
          </g>
        );
      }
      case "RR_BOX": {
        const a = pt(s.a);
        const b = pt(s.b);
        const rr = Number(s.rr ?? 2);
        const risk = Math.abs(b.price - a.price);
        const reward = risk * rr;
        const dirUp = b.price >= a.price;
        const xA = xOfIndex(indexOfTime(a.time));
        const xB = Math.min(PADDING_LEFT + plotW, xOfIndex(indexOfTime(b.time)));
        const yEntry = yOfPrice(a.price);
        const yStop = yOfPrice(dirUp ? a.price - risk : a.price + risk);
        const yTarget = yOfPrice(dirUp ? a.price + reward : a.price - reward);
        return (
          <g key={d.id}>
            <rect
              x={Math.min(xA, xB)}
              y={Math.min(yEntry, yStop)}
              width={Math.abs(xB - xA)}
              height={Math.abs(yStop - yEntry)}
              fill="#ef4444"
              fillOpacity={0.15}
              stroke="#ef4444"
              strokeWidth={0.8}
            />
            <rect
              x={Math.min(xA, xB)}
              y={Math.min(yEntry, yTarget)}
              width={Math.abs(xB - xA)}
              height={Math.abs(yTarget - yEntry)}
              fill="#22c55e"
              fillOpacity={0.15}
              stroke="#22c55e"
              strokeWidth={0.8}
            />
            <text
              x={Math.min(xA, xB) + 3}
              y={Math.min(yEntry, yStop) + 10}
              fill="#ef4444"
              fontSize={9}
            >
              risk 1R
            </text>
            <text
              x={Math.min(xA, xB) + 3}
              y={Math.max(yEntry, yTarget) - 3}
              fill="#22c55e"
              fontSize={9}
            >
              reward {rr}R
            </text>
          </g>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="relative w-full" data-testid="research-chart">
      {(title || symbol) && (
        <div className="absolute left-2 top-1 z-10 text-xs text-muted-foreground">
          {title ?? symbol}
        </div>
      )}
      {candleAt && (
        <div className="absolute right-16 top-1 z-10 flex gap-2 text-[10px] tabular-nums text-muted-foreground">
          <span>
            O <b className="text-foreground">{candleAt.open}</b>
          </span>
          <span>
            H <b className="text-foreground">{candleAt.high}</b>
          </span>
          <span>
            L <b className="text-foreground">{candleAt.low}</b>
          </span>
          <span>
            C <b className="text-foreground">{candleAt.close}</b>
          </span>
        </div>
      )}
      {activeTool && (
        <div className="absolute left-2 top-6 z-10 rounded bg-background/80 px-2 py-0.5 text-[10px] text-amber-600">
          Drawing: {activeTool} — click{" "}
          {activeTool === "HLINE" || activeTool === "VLINE" || activeTool === "TEXT"
            ? "once"
            : "two points"}{" "}
          (Esc cancels)
        </div>
      )}
      <svg
        ref={svgRef}
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="cursor-crosshair select-none bg-[#0b0e14]"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={() => {
          onMouseUp();
          setCrosshair(null);
        }}
        onWheel={onWheel}
        onClick={onClick}
        role="img"
        aria-label="Research candlestick chart"
      >
        {/* Session bands (§12) */}
        {bands.map((b, i) => {
          const xA = xOfIndex(indexOfTime(b.startTime));
          const xB = xOfIndex(indexOfTime(b.endTime));
          return (
            <rect
              key={`band-${i}`}
              x={Math.min(xA, xB)}
              y={PADDING_TOP}
              width={Math.max(0, Math.abs(xB - xA))}
              height={plotH}
              fill={b.color}
              opacity={b.opacity ?? 0.08}
            />
          );
        })}
        {/* Grid + price axis */}
        {Array.from({ length: 5 }, (_, i) => {
          const price = priceBounds.lo + ((priceBounds.hi - priceBounds.lo) * (i + 0.5)) / 5;
          const y = yOfPrice(price);
          return (
            <g key={`grid-${i}`}>
              <line
                x1={PADDING_LEFT}
                x2={PADDING_LEFT + plotW}
                y1={y}
                y2={y}
                stroke="#1e2530"
                strokeWidth={0.6}
              />
              <text x={width - PADDING_RIGHT + 4} y={y + 3} fill="#6b7686" fontSize={9}>
                {price.toFixed(priceDigits)}
              </text>
            </g>
          );
        })}
        {/* Time axis (5 ticks) */}
        {Array.from({ length: 5 }, (_, i) => {
          const idx = viewState.start + Math.round(((viewState.end - viewState.start) * i) / 4);
          const c = candles[idx];
          if (!c) return null;
          const x = xOfIndex(idx);
          return (
            <g key={`time-${i}`}>
              <line
                x1={x}
                x2={x}
                y1={PADDING_TOP}
                y2={PADDING_TOP + plotH}
                stroke="#1e2530"
                strokeWidth={0.6}
              />
              <text x={x} y={height - 8} fill="#6b7686" fontSize={9} textAnchor="middle">
                {new Date(c.time).toISOString().slice(5, 16).replace("T", " ")}
              </text>
            </g>
          );
        })}
        {/* Candles */}
        {visible.map((c, i) => {
          const idx = viewState.start + i;
          const x = xOfIndex(idx);
          const up = c.close >= c.open;
          const color = up ? "#26a69a" : "#ef5350";
          const bodyTop = yOfPrice(Math.max(c.open, c.close));
          const bodyBottom = yOfPrice(Math.min(c.open, c.close));
          const isSel = selected === idx || hoverCandle === idx;
          return (
            <g key={c.time} opacity={isSel ? 1 : 0.92}>
              <line
                x1={x}
                x2={x}
                y1={yOfPrice(c.high)}
                y2={yOfPrice(c.low)}
                stroke={color}
                strokeWidth={1}
              />
              <rect
                x={x - candleW / 2}
                width={candleW}
                y={bodyTop}
                height={Math.max(1, bodyBottom - bodyTop)}
                fill={color}
              />
            </g>
          );
        })}
        {/* Analysis zones (FVG/OB) */}
        {zones.map((z, i) => {
          const xA = xOfIndex(indexOfTime(z.startTime));
          const xB = xOfIndex(indexOfTime(z.endTime));
          const yT = yOfPrice(z.top);
          const yB = yOfPrice(z.bottom);
          return (
            <g key={`zone-${i}`}>
              <rect
                x={Math.min(xA, xB)}
                y={Math.min(yT, yB)}
                width={Math.max(2, Math.abs(xB - xA))}
                height={Math.max(1, Math.abs(yB - yT))}
                fill={z.color}
                opacity={z.opacity ?? 0.18}
              />
              {z.label && (
                <text
                  x={Math.min(xA, xB) + 2}
                  y={Math.min(yT, yB) + 10}
                  fill={z.color}
                  fontSize={8}
                >
                  {z.label}
                </text>
              )}
            </g>
          );
        })}
        {/* Liquidity / SL / TP levels */}
        {levels.map((l, i) => (
          <g key={`level-${i}`}>
            <line
              x1={PADDING_LEFT}
              x2={PADDING_LEFT + plotW}
              y1={yOfPrice(l.price)}
              y2={yOfPrice(l.price)}
              stroke={l.color}
              strokeWidth={1}
              strokeDasharray={l.dashed ? "5 4" : undefined}
              opacity={0.85}
            />
            <text x={PADDING_LEFT + 3} y={yOfPrice(l.price) - 3} fill={l.color} fontSize={9}>
              {l.label}
            </text>
          </g>
        ))}
        {/* Structure labels */}
        {labels.map((lb, i) => (
          <text
            key={`label-${i}`}
            x={xOfIndex(indexOfTime(lb.time))}
            y={yOfPrice(lb.price) + (lb.text.includes("H") ? -6 : 12)}
            fill={lb.color}
            fontSize={9}
            textAnchor="middle"
          >
            {lb.text}
          </text>
        ))}
        {/* Trade markers */}
        {markers.map((m, i) => {
          const x = xOfIndex(indexOfTime(m.time));
          const y = yOfPrice(m.price);
          const color =
            m.color ??
            (m.kind === "ENTRY_LONG"
              ? "#22c55e"
              : m.kind === "ENTRY_SHORT"
                ? "#ef4444"
                : m.kind === "SL"
                  ? "#f87171"
                  : m.kind === "TP"
                    ? "#4ade80"
                    : "#e5e7eb");
          const isEntry = m.kind === "ENTRY_LONG" || m.kind === "ENTRY_SHORT";
          return (
            <g key={`marker-${i}`}>
              {isEntry && <circle cx={x} cy={y} r={4} fill={color} />}
              {m.kind === "EXIT" && (
                <rect
                  x={x - 4}
                  y={y - 4}
                  width={8}
                  height={8}
                  fill={color}
                  transform={`rotate(45 ${x} ${y})`}
                />
              )}
              {(m.kind === "SL" || m.kind === "TP" || m.kind === "SIGNAL") && (
                <path d={`M ${x - 4} ${y} l 4 -4 l 4 4 z`} fill={color} />
              )}
              {m.label && (
                <text x={x + 6} y={y + 3} fill={color} fontSize={9}>
                  {m.label}
                </text>
              )}
            </g>
          );
        })}
        {/* Saved drawings */}
        {drawings.map(renderDrawing)}
        {/* Pending drawing points */}
        {pendingPoints.map((p, i) => (
          <circle
            key={`pending-${i}`}
            cx={xOfIndex(indexOfTime(p.time))}
            cy={yOfPrice(p.price)}
            r={3}
            fill="#fbbf24"
          />
        ))}
        {/* Crosshair */}
        {crosshair && (
          <g pointerEvents="none">
            <line
              x1={crosshair.x}
              x2={crosshair.x}
              y1={PADDING_TOP}
              y2={PADDING_TOP + plotH}
              stroke="#4b5563"
              strokeWidth={0.7}
              strokeDasharray="3 3"
            />
            <line
              x1={PADDING_LEFT}
              x2={PADDING_LEFT + plotW}
              y1={crosshair.y}
              y2={crosshair.y}
              stroke="#4b5563"
              strokeWidth={0.7}
              strokeDasharray="3 3"
            />
            <text x={width - PADDING_RIGHT + 4} y={crosshair.y + 3} fill="#9ca3af" fontSize={9}>
              {priceAtY(crosshair.y).toFixed(priceDigits)}
            </text>
          </g>
        )}
      </svg>
      {onDrawingDelete && drawings.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
          {drawings.map((d) => (
            <span
              key={d.id}
              className="rounded border border-border px-1.5 py-0.5"
              style={{ color: d.color }}
            >
              {d.kind}
              {d.label ? ` · ${d.label}` : ""}
              <button
                type="button"
                aria-label={`Delete ${d.kind} drawing`}
                className="ml-1 text-red-500"
                onClick={() => onDrawingDelete(d.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
