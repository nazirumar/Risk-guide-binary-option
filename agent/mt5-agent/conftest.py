"""pytest fixtures — a stub MetaTrader5 module injected BEFORE collector import.

CI runs everywhere (no Windows, no MT5). Real-terminal tests require
MT5_REAL=1 + Windows + the official MetaTrader5 package.
"""

from __future__ import annotations

import sys
import time
import types
from collections import namedtuple

import pytest


class _Bar(dict):
    def __getitem__(self, k):
        return dict.__getitem__(self, k)


@pytest.fixture
def stub_mt5(monkeypatch):
    """A faithful stub of the official MetaTrader5 surface used by the collector."""
    mt5 = types.ModuleType("MetaTrader5")

    AccountInfo = namedtuple(
        "AccountInfo", "login company server currency balance equity margin margin_free margin_level leverage trade_mode"
    )
    TerminalInfo = namedtuple("TerminalInfo", "name build company path connected trade_allowed")
    Position = namedtuple(
        "Position", "ticket identifier symbol type volume price_open price_current sl tp time profit swap magic comment"
    )
    Order = namedtuple("Order", "ticket symbol type volume_current price_open price_current sl tp time_setup magic comment state")
    SymbolInfo = namedtuple(
        "SymbolInfo",
        "name description currency_base currency_profit trade_contract_size digits point trade_tick_size trade_tick_value volume_min volume_max volume_step trade_mode margin_initial",
    )
    Tick = namedtuple("Tick", "bid ask last time")
    Deal = namedtuple("Deal", "ticket order position_id symbol type entry volume price profit commission swap fee time time_msc comment")

    mt5.initialize = lambda *a, **k: True
    mt5.login = lambda *a, **k: True
    mt5.shutdown = lambda: None
    mt5.last_error = lambda: (0, "ok")
    mt5.version = lambda: ("5.55.0", 4410, "Demo")
    mt5.terminal_info = lambda: TerminalInfo("MetaTrader 5", 4410, "Demo Broker Ltd", "C:/MT5/terminal64.exe", True, True)
    mt5.account_info = lambda: AccountInfo(
        12345678, "Demo Broker Ltd", "DemoBroker-MT5", "USD", 10500.0, 10512.34, 150.0, 10362.34, 70.08, 100, 0
    )
    now = int(time.time())
    mt5.positions_get = lambda *a, **k: (
        Position(7000001, 7000001, "EURUSD.a", 0, 0.10, 1.085, 1.0875, 1.080, 1.095, now - 3600, 25.0, -0.4, 0, ""),
        Position(7000002, 7000002, "XAUUSD", 1, 0.05, 2650.0, 2648.5, 0.0, 0.0, now - 7200, -7.5, 0.9, 111, ""),
    )
    mt5.orders_get = lambda *a, **k: (
        Order(900001, "GBPUSD", 2, 0.10, 1.2700, 1.2695, 1.2750, 1.2600, now - 60, 0, "pending", 5),
    )
    mt5.symbols_get = lambda *names: (
        SymbolInfo("EURUSD.a", "Euro vs US Dollar", "EUR", "USD", 100000.0, 5, 0.00001, 0.00001, 1.0, 0.01, 100.0, 0.01, 4, 0.0),
        SymbolInfo("XAUUSD", "Gold vs US Dollar", "XAU", "USD", 100.0, 2, 0.01, 0.01, 1.0, 0.01, 50.0, 0.01, 4, 0.0),
        SymbolInfo("GBPUSD", "Pound vs US Dollar", "GBP", "USD", 100000.0, 5, 0.00001, 0.00001, 1.0, 0.01, 100.0, 0.01, 4, 0.0),
    )
    mt5.symbol_info_tick = lambda sym: Tick(*{"EURUSD.a": (1.0873, 1.0875, 0, now), "XAUUSD": (2648.4, 2648.6, 0, now), "GBPUSD": (1.2695, 1.2697, 0, now)}.get(sym, (0, 0, 0, now)))
    mt5.history_select = lambda a, b: True
    _deals = (
        Deal(3000001, 2000001, 7000001, "EURUSD.a", 0, 0, 0.10, 1.085, 0.0, -0.35, 0.0, 0.0, now - 3600, (now - 3600) * 1000, "entry"),
        Deal(3000002, 2000002, 7000001, "EURUSD.a", 1, 1, 0.04, 1.090, 40.0, -0.14, 0.0, 0.0, now - 1800, (now - 1800) * 1000, "partial exit"),
        Deal(3000003, 2000003, 7000001, "EURUSD.a", 1, 1, 0.06, 1.092, 42.0, -0.21, 0.0, 0.0, now - 900, (now - 900) * 1000, "final exit"),
        Deal(3000004, 2000004, 7000002, "XAUUSD", 0, 0, 0.05, 2650.0, 0.0, -0.20, 0.0, 0.0, now - 7200, (now - 7200) * 1000, ""),
    )

    def _deals_get(*a, **k):
        return _deals

    mt5.history_deals_get = _deals_get
    mt5.copy_rates_from_pos = lambda sym, tf, start, count: [
        _Bar({"time": now - i * 300, "open": 1.0860, "high": 1.0870, "low": 1.0850, "close": 1.0865, "tick_volume": 120, "spread": 10})
        for i in range(count)
    ]

    monkeypatch.setitem(sys.modules, "MetaTrader5", mt5)
    return mt5
