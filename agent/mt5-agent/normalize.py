"""
Agent-side normalization (§12) — mirrors the server's normalize.ts (the
server re-validates everything; the agent normalizes so payloads are
compact and malformed data is visible in the agent's own logs too).
"""

from __future__ import annotations

import re
from typing import Any

TIMEFRAME_CONSTANTS = {
    "M1": 1, "M5": 5, "M15": 15, "M30": 30, "H1": 16385, "H4": 16388, "D1": 16408, "W1": 32769,
}

_DECOR_RE = re.compile(r"^([A-Z0-9]{2,12})(?:[.\-][A-Z0-9]{1,8})+$")


def normalize_symbol(raw: str, rules: list[str] | None = None) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    for rule in rules or []:
        r = rule.strip().lower()
        if r.startswith("suffix:") and s.endswith(rule[7:]):
            s = s[: -len(rule[7:])]
        elif r.startswith("prefix:") and s.startswith(rule[7:]):
            s = s[len(rule[7:]):]
        elif r.startswith("exact:"):
            value, _, replacement = rule[6:].partition("=")
            if s == value:
                return replacement.upper()
    upper = s.upper()
    m = _DECOR_RE.match(upper)
    return m.group(1) if m else upper


def _num(v: Any, ndigits: int | None = None) -> str | None:
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")):
        return None
    return f"{f:.{ndigits}f}" if ndigits is not None else repr(f)


def build_sync_payload(
    collector,
    agent_version: str,
    history_days: int,
    last_deal_time_sec: int | None,
    history_full: bool,
    symbol_map_rules: list[str],
    candle_limit: int,
    timeframes: list[str],
) -> dict:
    """Collect + normalize one snapshot. Watermarks keep pushes incremental."""
    account = collector.account_info()
    positions = collector.positions_get()
    orders = collector.orders_get()

    spec_symbols = sorted({p["symbol"] for p in positions} | {o["symbol"] for o in orders} | {q for q in ()})
    # Specs for everything the terminal tracks + symbols in use.
    specs = collector.symbols_get_specs()
    quote_symbols = sorted({p["symbol"] for p in positions} | {o["symbol"] for o in orders} |
                           {s["name"] for s in specs if normalize_symbol(s["name"], symbol_map_rules) in
                            {"EURUSD", "GBPUSD", "USDJPY", "XAUUSD"}})
    quotes = collector.quotes_get(quote_symbols[:60])

    # Incremental deals: from the last pushed deal time (or N days back).
    import time as _time
    now_sec = int(_time.time())
    from_sec = None if history_full else (last_deal_time_sec or now_sec - history_days * 86400)
    deals = collector.deals_history(from_sec)

    candles: list[dict] = []
    for sym in quote_symbols[:12]:
        for tf in timeframes:
            const = TIMEFRAME_CONSTANTS.get(tf.upper())
            if const is None:
                continue
            for bar in collector.candles(sym, const, min(candle_limit, 2000)):
                candles.append({**bar, "timeframe": tf.upper()})

    deals_to_sec = max((d["time"] for d in deals), default=last_deal_time_sec or 0)

    payload: dict[str, Any] = {
        "agent_version": agent_version,
        "terminal": collector.terminal_info,
        "account": {
            **(account or {}),
            "login": (account or {}).get("login"),
        } if account else None,
        "positions": [
            {
                "ticket": p["ticket"], "identifier": p["identifier"], "symbol": p["symbol"],
                "type": p["type"], "volume": _num(p["volume"], 2), "price_open": _num(p["price_open"], 8),
                "price_current": _num(p["price_current"], 8), "sl": _num(p["sl"], 8), "tp": _num(p["tp"], 8),
                "time": p["time"], "profit": _num(p["profit"], 2), "swap": _num(p["swap"], 2),
                "commission": None, "magic": p["magic"], "comment": p["comment"],
            }
            for p in positions
        ],
        "orders": [
            {
                "ticket": o["ticket"], "symbol": o["symbol"], "type": o["type"],
                "volume_current": _num(o["volume_current"], 2), "price_open": _num(o["price_open"], 8),
                "price_current": _num(o["price_current"], 8), "sl": _num(o["sl"], 8), "tp": _num(o["tp"], 8),
                "time_setup": o["time_setup"], "magic": o["magic"], "comment": o["comment"], "state": o["state"],
            }
            for o in orders
        ],
        "deals": [
            {
                "ticket": d["ticket"], "order": d["order"], "position_id": d["position_id"],
                "symbol": d["symbol"], "type": d["type"], "entry": d["entry"],
                "volume": _num(d["volume"], 2), "price": _num(d["price"], 8),
                "profit": _num(d["profit"], 2), "commission": _num(d["commission"], 2),
                "swap": _num(d["swap"], 2), "fee": _num(d["fee"], 2),
                "time": d["time"], "time_msc": d["time_msc"], "comment": d["comment"],
            }
            for d in deals
        ],
        "symbol_specs": specs,
        "quotes": [
            {
                "symbol": q["symbol"], "bid": _num(q["bid"], 8), "ask": _num(q["ask"], 8),
                "last": _num(q["last"], 8), "spread_pips": q["spread_pips"], "time": q["time"],
            }
            for q in quotes
        ],
        "candles": [
            {
                "symbol": normalize_symbol(c["symbol"], symbol_map_rules), "symbol_raw": c["symbol"],
                "timeframe": c["timeframe"],
                "time": c["time"], "open": _num(c["open"], 8), "high": _num(c["high"], 8),
                "low": _num(c["low"], 8), "close": _num(c["close"], 8),
                "tick_volume": c["tick_volume"], "spread": c["spread"],
            }
            for c in candles
        ],
        "history_from_sec": from_sec,
        "_watermarks": {"deals_to_sec": deals_to_sec},
    }
    return payload
