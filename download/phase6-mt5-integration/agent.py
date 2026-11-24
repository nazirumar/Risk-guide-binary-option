#!/usr/bin/env python3
"""
RiskGuard MT5 Local Agent — Phase 6 (§14).

A lightweight READ-ONLY Windows daemon that connects to a locally installed
MetaTrader 5 terminal, collects account/position/order/history/market data,
and pushes it to RiskGuard over OUTBOUND HTTPS (no inbound firewall ports,
nothing exposed to the public internet).

Hard security properties:
  - The only MetaTrader5 functions invoked are in the READ allowlist
    (collector.py re-enforces the same guard as the server).
  - The MT5 account password never leaves this machine (terminal-managed
    auth is preferred; if a login is configured it stays in the local
    config file with 0600 permissions and is never transmitted).
  - The connection token authenticates this agent to RiskGuard and is sent
    ONLY over HTTPS to the configured server.

Usage:
    python agent.py --config mt5-agent.toml [--once] [--health-port 8765]

Config file (TOML) — see docs/integrations/MT5_LOCAL_AGENT_SETUP.md:
    server_url = "https://riskguard.example.com"
    token = "rgmt5_..."          # from the MT5 Connection Center
    sync_interval_sec = 60
    history_days = 90
    symbol_map_rules = ["suffix:.a", "prefix:m"]
    # optional (leave unset for terminal-managed auth):
    mt5_login = 0
    mt5_password = ""
    mt5_server = ""
"""

from __future__ import annotations

import argparse
import logging
import signal
import sys
import time
from pathlib import Path

from config import AgentConfig, load_config
from collector import Mt5Collector, Mt5TerminalError
from normalize import build_sync_payload
from sync_client import SyncClient
from redact import setup_logging

logger = logging.getLogger("mt5-agent")

RUNNING = {"flag": True}


def _stop(signum, _frame) -> None:
    logger.info("shutdown signal received (%s) — finishing current cycle", signal.Signals(signum).name)
    RUNNING["flag"] = False


def run_cycle(cfg: AgentConfig, collector: Mt5Collector, client: SyncClient, state: dict) -> bool:
    """One collect→push cycle. Returns True when the push succeeded."""
    try:
        collector.connect(cfg.mt5_login, cfg.mt5_password, cfg.mt5_server)
    except Mt5TerminalError as e:
        logger.warning("terminal unavailable: %s", e)
        return False

    try:
        # Sync-now requests arrive through the handshake response.
        handshake = client.handshake(collector.terminal_info(), state.get("agent_version", "unknown"))
        if handshake.get("syncNowRequested"):
            logger.info("server requested an immediate full push")

        payload = build_sync_payload(
            collector=collector,
            agent_version=state.get("agent_version", "unknown"),
            history_days=cfg.history_days,
            last_deal_time_sec=state.get("last_deal_time_sec"),
            history_full=handshake.get("syncNowRequested") is True,
            symbol_map_rules=cfg.symbol_map_rules,
            candle_limit=cfg.candle_limit,
            timeframes=cfg.timeframes,
        )

        result = client.push(payload, kind="INITIAL" if handshake.get("syncNowRequested") else "INCREMENTAL")
        if result.get("ok"):
            stats = result.get("stats", {})
            state["last_deal_time_sec"] = payload.get("_watermarks", {}).get("deals_to_sec")
            logger.info("push ok (%sms) — deals:%s positions:%s specs:%s",
                        result.get("durationMs"), stats.get("dealsImported"),
                        stats.get("positionsUpserted"), stats.get("specsUpdated"))
            return True
        logger.warning("push rejected: %s", result.get("error"))
        return False
    finally:
        collector.disconnect()


def main() -> int:
    parser = argparse.ArgumentParser(description="RiskGuard MT5 read-only agent")
    parser.add_argument("--config", default="mt5-agent.toml")
    parser.add_argument("--once", action="store_true", help="run a single cycle and exit")
    parser.add_argument("--health-port", type=int, default=0, help="optional localhost-only health endpoint")
    args = parser.parse_args()

    cfg = load_config(Path(args.config))
    setup_logging(cfg.log_level, cfg.log_file)
    logger.info("agent starting — server %s, interval %ss, READ-ONLY mode", cfg.server_url, cfg.sync_interval_sec)

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    collector = Mt5Collector()
    client = SyncClient(cfg.server_url, cfg.token, cfg.request_timeout_sec, cfg.max_retries, cfg.retry_backoff_sec)
    state: dict = {"agent_version": "1.0.0", "last_deal_time_sec": None}

    if args.health_port:
        from health import serve_health_endpoint  # imported lazily: optional dep
        serve_health_endpoint(args.health_port, state)  # binds 127.0.0.1 ONLY

    if args.once:
        ok = run_cycle(cfg, collector, client, state)
        return 0 if ok else 1

    backoff = cfg.retry_backoff_sec
    while RUNNING["flag"]:
        started = time.monotonic()
        ok = run_cycle(cfg, collector, client, state)
        backoff = cfg.retry_backoff_sec if ok else min(backoff * 2, cfg.retry_backoff_max_sec)
        elapsed = time.monotonic() - started
        sleep_for = max(1.0, cfg.sync_interval_sec - elapsed) if ok else backoff
        # sleep in short slices so shutdown stays responsive
        deadline = time.monotonic() + sleep_for
        while RUNNING["flag"] and time.monotonic() < deadline:
            time.sleep(0.5)
    logger.info("agent stopped cleanly")
    return 0


if __name__ == "__main__":
    sys.exit(main())
