"""
MT5 read-only collector (§4/§5).

Wraps the official MetaTrader5 Python package with:
  - the SAME read-only capability guard the server enforces
    (every call goes through `_read`, which raises on any non-allowlisted
    capability — order_send et al. are structurally unreachable);
  - typed exceptions with actionable messages (§17 error taxonomy);
  - clean connect/disconnect lifecycle.

The `MetaTrader5` import is deferred so the module can be unit-tested on
any OS with a stub module (CI has no Windows terminal).
"""

from __future__ import annotations

import logging
import sys
import time
from typing import Any

logger = logging.getLogger("mt5-agent.collector")

# Mirror of the server allowlist (docs/integrations/MT5_READ_ONLY_SECURITY.md).
READ_CAPABILITIES: frozenset[str] = frozenset({
    "initialize", "login", "shutdown", "version", "last_error",
    "account_info", "terminal_info",
    "symbols_total", "symbols_get", "symbol_info", "symbol_info_tick",
    "symbol_select", "symbol_info_session",
    "positions_total", "positions_get", "positions_get_by_ticket",
    "orders_total", "orders_get", "orders_get_by_ticket",
    "history_orders_total", "history_orders_get",
    "history_deals_total", "history_deals_get", "history_select",
    "copy_rates_from_pos", "copy_rates_from", "copy_rates_range",
    "copy_ticks_from", "copy_ticks_range",
    "time", "time_trade_server",
})

FORBIDDEN: frozenset[str] = frozenset({
    "order_send", "order_check", "order_calc_margin", "order_calc_profit",
    "ORDER_FILLING_IOC",  # harmless constants excluded too — keep the surface minimal
})


class Mt5TerminalError(Exception):
    """Terminal unavailable / not authorized — message is actionable."""

    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def _load_mt5() -> Any:
    """Import the real MetaTrader5 module (Windows) or a test-provided stub.

    Tests inject a stub via `sys.modules["MetaTrader5"]` BEFORE importing
    this module — the production Windows machine has the official package.
    """
    if "MetaTrader5" in sys.modules:
        return sys.modules["MetaTrader5"]
    try:
        import MetaTrader5  # type: ignore[import-not-found]
        return MetaTrader5
    except ImportError as e:
        raise Mt5TerminalError(
            "TERMINAL_NOT_INSTALLED",
            "The MetaTrader5 Python package is not installed on this machine. "
            "Install it with: pip install MetaTrader5 (Windows + MT5 terminal required).",
        ) from e


class Mt5Collector:
    """One collector instance per agent process (no concurrent state)."""

    def __init__(self) -> None:
        self._mt5: Any | None = None
        self._connected = False
        self._terminal_info_cache: dict | None = None

    # ── the guard ────────────────────────────────────────────────────────────
    def _read(self, capability: str, fn, *args, **kwargs):
        if capability in FORBIDDEN or capability not in READ_CAPABILITIES:
            raise RuntimeError(f"FORBIDDEN operation '{capability}' — collector is strictly READ-ONLY")
        assert self._mt5 is not None, "collector not connected"
        return fn(*args, **kwargs)

    # ── lifecycle ────────────────────────────────────────────────────────────
    def connect(self, login: int = 0, password: str = "", server: str = "") -> None:
        mt5 = _load_mt5()
        self._mt5 = mt5
        if not self._read("initialize", mt5.initialize):
            raise Mt5TerminalError(
                "TERMINAL_NOT_RUNNING",
                "Could not initialize the MT5 terminal — is it installed and running?",
                retryable=True,
            )
        if login:
            if not self._read("login", mt5.login, login, password=password, server=server):
                code, desc = (mt5.last_error() or (0, "unknown"))[:2]
                raise Mt5TerminalError(
                    "TERMINAL_NOT_AUTHORIZED",
                    f"MT5 login failed for terminal account (error {code}: {desc}). "
                    "Check mt5_login/mt5_server in the config, or remove them to use the already-logged-in terminal.",
                )
        info = self._read("terminal_info", mt5.terminal_info)
        if info is None:
            raise Mt5TerminalError("TERMINAL_NOT_RUNNING", "MT5 terminal info unavailable.", retryable=True)
        self._terminal_info_cache = {
            "name": getattr(info, "name", None),
            "build": getattr(info, "build", None),
            "company": getattr(info, "company", None),
            "path": getattr(info, "path", None),
            "connected": bool(getattr(info, "connected", False)),
            "trade_allowed": bool(getattr(info, "trade_allowed", False)),
        }
        self._connected = True
        logger.info("terminal connected: %s build %s (%s)", self._terminal_info_cache["name"], self._terminal_info_cache["build"], self._terminal_info_cache["company"])

    def disconnect(self) -> None:
        if self._mt5 is not None and self._connected:
            try:
                self._read("shutdown", self._mt5.shutdown)
            except Exception:  # pragma: no cover
                pass
        self._connected = False
        self._mt5 = None
        logger.info("terminal disconnected cleanly")

    # ── capability surface (mirrors the server connector) ────────────────────
    @property
    def terminal_info(self) -> dict | None:
        return self._terminal_info_cache

    def account_info(self) -> dict | None:
        info = self._read("account_info", self._mt5.account_info)
        if info is None:
            return None
        return {
            "login": str(getattr(info, "login", "")),
            "company": getattr(info, "company", None),
            "server": getattr(info, "server", None),
            "currency": getattr(info, "currency", ""),
            "balance": float(getattr(info, "balance", 0.0)),
            "equity": float(getattr(info, "equity", 0.0)),
            "margin": float(getattr(info, "margin", 0.0)),
            "margin_free": float(getattr(info, "margin_free", 0.0)),
            "margin_level": float(getattr(info, "margin_level", 0.0)) if getattr(info, "margin_level", 0.0) else None,
            "leverage": int(getattr(info, "leverage", 0)) or None,
            "trade_mode": int(getattr(info, "trade_mode", 0)),
        }

    def positions_get(self) -> list[dict]:
        rows = self._read("positions_get", self._mt5.positions_get) or ()
        return [self._position_to_dict(p) for p in rows]

    @staticmethod
    def _position_to_dict(p) -> dict:  # noqa: ANN001
        return {
            "ticket": str(p.ticket),
            "identifier": str(getattr(p, "identifier", p.ticket)),
            "symbol": p.symbol,
            "type": int(p.type),
            "volume": float(p.volume),
            "price_open": float(p.price_open),
            "price_current": float(getattr(p, "price_current", 0.0)) or None,
            "sl": float(p.sl) if p.sl else None,
            "tp": float(p.tp) if p.tp else None,
            "time": int(p.time),
            "profit": float(p.profit),
            "swap": float(p.swap),
            "commission": None,  # MT5 exposes commission at deal level
            "magic": str(p.magic) if p.magic else None,
            "comment": p.comment or None,
        }

    def orders_get(self) -> list[dict]:
        rows = self._read("orders_get", self._mt5.orders_get) or ()
        out = []
        for o in rows:
            out.append({
                "ticket": str(o.ticket),
                "symbol": o.symbol,
                "type": int(o.type),
                "volume_current": float(getattr(o, "volume_current", None) or getattr(o, "volume", 0.0)),
                "price_open": float(o.price_open) if o.price_open else None,
                "price_current": float(getattr(o, "price_current", 0.0)) or None,
                "sl": float(o.sl) if o.sl else None,
                "tp": float(o.tp) if o.tp else None,
                "time_setup": int(o.time_setup) if o.time_setup else None,
                "magic": str(o.magic) if o.magic else None,
                "comment": o.comment or None,
                "state": int(getattr(o, "state", 0)),
            })
        return out

    def symbols_get_specs(self, symbols: list[str] | None = None) -> list[dict]:
        rows = self._read("symbols_get", self._mt5.symbols_get, *symbols) if symbols else self._read("symbols_get", self._mt5.symbols_get)
        rows = rows or ()
        out = []
        for s in rows:
            out.append({
                "name": s.name,
                "description": s.description or None,
                "currency_base": getattr(s, "currency_base", None),
                "currency_profit": getattr(s, "currency_profit", None),
                "trade_contract_size": float(s.trade_contract_size) if s.trade_contract_size else None,
                "digits": int(s.digits) if s.digits is not None else None,
                "point": float(s.point) if s.point else None,
                "trade_tick_size": float(s.trade_tick_size) if s.trade_tick_size else None,
                "trade_tick_value": float(s.trade_tick_value) if s.trade_tick_value else None,
                "volume_min": float(s.volume_min) if s.volume_min else None,
                "volume_max": float(s.volume_max) if s.volume_max else None,
                "volume_step": float(s.volume_step) if s.volume_step else None,
                "trade_mode": int(s.trade_mode) if s.trade_mode is not None else None,
                "margin_initial": float(s.margin_initial) if getattr(s, "margin_initial", 0) else None,
            })
        return out

    def quotes_get(self, symbols: list[str]) -> list[dict]:
        out = []
        for sym in symbols:
            tick = self._read("symbol_info_tick", self._mt5.symbol_info_tick, sym)
            if tick is None:
                continue
            bid = float(tick.bid) if tick.bid else None
            ask = float(tick.ask) if tick.ask else None
            out.append({
                "symbol": sym,
                "bid": bid,
                "ask": ask,
                "last": float(tick.last) if getattr(tick, "last", 0) else None,
                "spread_pips": None,  # computed server-side from specs
                "time": int(tick.time) if tick.time else None,
            })
        return out

    def deals_history(self, from_sec: int | None, to_sec: int | None = None) -> list[dict]:
        """Deals from a checkpoint (or full history when from_sec is None)."""
        to_sec = to_sec or int(time.time()) + 3600
        if from_sec is None:
            from_sec = int(time.time()) - 10 * 365 * 86400  # terminal-managed full history
        if not self._read("history_select", self._mt5.history_select, from_sec, to_sec):
            raise Mt5TerminalError("HISTORY_UNAVAILABLE", "MT5 history request failed — retry later.", retryable=True)
        rows = self._read("history_deals_get", self._mt5.history_deals_get, from_sec, to_sec) or ()
        out = []
        for d in rows:
            out.append({
                "ticket": str(d.ticket),
                "order": str(d.order) if d.order else None,
                "position_id": str(getattr(d, "position_id", 0)) or None,
                "symbol": d.symbol or None,
                "type": int(d.type),
                "entry": int(d.entry) if getattr(d, "entry", None) is not None else None,
                "volume": float(d.volume) if d.volume else 0.0,
                "price": float(d.price) if d.price else None,
                "profit": float(d.profit),
                "commission": float(d.commission or 0.0),
                "swap": float(d.swap or 0.0),
                "fee": float(d.fee or 0.0),
                "time": int(d.time),
                "time_msc": int(d.time_msc) if getattr(d, "time_msc", 0) else int(d.time) * 1000,
                "comment": d.comment or None,
            })
        return out

    def candles(self, symbol: str, timeframe_const: int, count: int) -> list[dict]:
        rates = self._read("copy_rates_from_pos", self._mt5.copy_rates_from_pos, symbol, timeframe_const, 0, count)
        if rates is None:
            return []
        out = []
        for r in rates:
            out.append({
                "symbol": symbol,
                "time": int(r["time"]),
                "open": float(r["open"]),
                "high": float(r["high"]),
                "low": float(r["low"]),
                "close": float(r["close"]),
                "tick_volume": int(r["tick_volume"]),
                "spread": int(r["spread"]),
            })
        return out
