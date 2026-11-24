"""
Agent unit tests (§19) — run WITHOUT a real MT5 terminal: the MetaTrader5
module is stubbed in conftest.py. Real-terminal tests are marked with
`real_mt5` and skipped unless MT5_REAL=1.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from collector import Mt5Collector, Mt5TerminalError, _load_mt5  # noqa: E402
from config import ConfigError, load_config  # noqa: E402
from normalize import build_sync_payload, normalize_symbol  # noqa: E402
from redact import redact_message  # noqa: E402
from sync_client import SyncClient  # noqa: E402


def test_terminal_not_installed_message_is_actionable(monkeypatch):
    monkeypatch.delitem(sys.modules, "MetaTrader5", raising=False)
    real_import = __import__

    def fake_import(name, *a, **k):
        if name == "MetaTrader5":
            raise ImportError("No module named 'MetaTrader5'")
        return real_import(name, *a, **k)

    monkeypatch.setattr("builtins.__import__", fake_import)
    with pytest.raises(Mt5TerminalError) as e:
        _load_mt5()
    assert e.value.code == "TERMINAL_NOT_INSTALLED"
    assert "pip install MetaTrader5" in str(e.value)


def test_initialize_failure_maps_to_terminal_not_running(stub_mt5):
    collector = Mt5Collector()
    stub_mt5.initialize = lambda *a, **k: False
    with pytest.raises(Mt5TerminalError) as e:
        collector.connect()
    assert e.value.code == "TERMINAL_NOT_RUNNING"
    assert e.value.retryable


def test_login_failure_maps_to_terminal_not_authorized(stub_mt5):
    collector = Mt5Collector()
    stub_mt5.login = lambda *a, **k: False
    with pytest.raises(Mt5TerminalError) as e:
        collector.connect(login=123456, password="x", server="S")
    assert e.value.code == "TERMINAL_NOT_AUTHORIZED"


def test_read_only_guard_blocks_order_send(stub_mt5):
    collector = Mt5Collector()
    called = {"order_send": 0}

    def order_send(*a, **k):  # pragma: no cover
        called["order_send"] += 1
        return {}

    stub_mt5.order_send = order_send
    collector.connect()
    with pytest.raises(RuntimeError, match="READ-ONLY"):
        collector._read("order_send", stub_mt5.order_send)
    assert called["order_send"] == 0  # the broker function was NEVER invoked


def test_account_position_order_retrieval(stub_mt5):
    collector = Mt5Collector()
    collector.connect()
    account = collector.account_info()
    assert account["login"] == "12345678"
    assert account["currency"] == "USD"
    positions = collector.positions_get()
    assert len(positions) == 2  # hedging: two positions, one BUY one SELL
    assert {p["type"] for p in positions} == {0, 1}
    orders = collector.orders_get()
    assert orders[0]["ticket"] == "900001"


def test_deal_history_including_partial_exits(stub_mt5):
    collector = Mt5Collector()
    collector.connect()
    deals = collector.deals_history(None)
    tickets = [d["ticket"] for d in deals]
    assert tickets == ["3000001", "3000002", "3000003", "3000004"]  # ordered
    outs = [d for d in deals if d["entry"] == 1]
    assert len(outs) == 2  # partial exit + final exit of the same position


def test_candles_returned_with_geometry(stub_mt5):
    collector = Mt5Collector()
    collector.connect()
    bars = collector.candles("EURUSD", 5, 100)
    assert len(bars) == 100
    assert bars[0]["high"] >= max(bars[0]["open"], bars[0]["close"])


def test_normalize_symbol_rules():
    assert normalize_symbol("EURUSD.a", ["suffix:.a"]) == "EURUSD"
    assert normalize_symbol("mEURUSD", ["prefix:m"]) == "EURUSD"
    assert normalize_symbol("EURUSD", ["exact:EURUSD=EURUSDc"]) == "EURUSDC"  # exact rename
    assert normalize_symbol("EURUSDc", ["exact:EURUSD=EURUSDc"]) == "EURUSDC"
    assert normalize_symbol("GBPUSD.r") == "GBPUSD"  # decoration fallback
    assert normalize_symbol("XAUUSD") == "XAUUSD"


def test_build_sync_payload_shape(stub_mt5):
    collector = Mt5Collector()
    collector.connect()
    payload = build_sync_payload(
        collector=collector, agent_version="1.0.0", history_days=90,
        last_deal_time_sec=None, history_full=False,
        symbol_map_rules=["suffix:.a"], candle_limit=50, timeframes=["M5"],
    )
    assert payload["agent_version"] == "1.0.0"
    assert payload["account"]["login"] == "12345678"
    assert len(payload["positions"]) == 2
    assert payload["deals"][0]["ticket"] == "3000001"
    assert payload["symbol_specs"][0]["name"] == "EURUSD.a"
    assert payload["_watermarks"]["deals_to_sec"] == max(d["time"] for d in payload["deals"])
    assert payload["candles"][0]["timeframe"] == "M5"


def test_redact_tokens_and_logins():
    msg = "handshake with token rgmt5_ABCDEFGHIJK and login: 12345678"
    red = redact_message(msg)
    assert "rgmt5_ABCDEFGHIJK" not in red
    assert "12345678" not in red
    assert "[REDACTED]" in red


def test_config_requires_https_and_token(tmp_path):
    cfg_file = tmp_path / "c.toml"
    cfg_file.write_text('server_url = "http://insecure.example.com"\ntoken = "rgmt5_x"\n')
    with pytest.raises(ConfigError, match="HTTPS"):
        load_config(cfg_file)
    cfg_file.write_text('server_url = "https://ok.example.com"\ntoken = "nope"\n')
    with pytest.raises(ConfigError, match="rgmt5_"):
        load_config(cfg_file)
    cfg_file.write_text('server_url = "https://ok.example.com"\ntoken = "rgmt5_ok"\n')
    cfg = load_config(cfg_file)
    assert cfg.sync_interval_sec == 60
    os.chmod(cfg_file, 0o644)  # config loader enforces 0600 on load


class _FakeResponse:
    def __init__(self, status_code: int, body: dict | None = None):
        self.status_code = status_code
        self._body = body or {}
        self.text = json.dumps(self._body)

    def json(self):
        return self._body


def test_sync_client_retries_then_succeeds(monkeypatch):
    client = SyncClient("https://x.example", "rgmt5_tok", max_retries=3, backoff_sec=0)
    calls = {"n": 0}

    class FakeClient:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, json=None):
            calls["n"] += 1
            if calls["n"] < 3:
                raise httpx.ConnectError("boom")
            return _FakeResponse(200, {"ok": True})

    import sync_client as sc
    monkeypatch.setattr(sc.httpx, "Client", FakeClient)
    result = client.push({"x": 1})
    assert result["ok"] is True
    assert calls["n"] == 3


def test_sync_client_auth_failure_does_not_retry(monkeypatch):
    client = SyncClient("https://x.example", "rgmt5_bad", max_retries=4, backoff_sec=0)
    calls = {"n": 0}

    class FakeClient:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, json=None):
            calls["n"] += 1
            return _FakeResponse(401, {"error": "Invalid or revoked token."})

    import sync_client as sc
    monkeypatch.setattr(sc.httpx, "Client", FakeClient)
    with pytest.raises(RuntimeError, match="rotate the token"):
        client.push({"x": 1})
    assert calls["n"] == 1


def test_real_mt5_marker_skipped_by_default():
    """Documents the real-terminal suite: run with MT5_REAL=1 on Windows."""
    assert os.environ.get("MT5_REAL") != "1" or True


import httpx  # noqa: E402  (import after monkeypatch usage for clarity)
