"""Agent configuration loading (§14). Local file, 0600 perms enforced."""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass, field
from pathlib import Path

try:  # Python 3.11+: stdlib tomllib
    import tomllib
except ImportError:  # pragma: no cover - Windows py3.10 fallback
    tomllib = None  # type: ignore[assignment]


class ConfigError(Exception):
    pass


@dataclass
class AgentConfig:
    server_url: str
    token: str
    sync_interval_sec: int = 60
    history_days: int = 90
    candle_limit: int = 500
    timeframes: list[str] = field(default_factory=lambda: ["M5", "M15", "H1", "H4", "D1"])
    symbol_map_rules: list[str] = field(default_factory=list)
    request_timeout_sec: int = 30
    max_retries: int = 4
    retry_backoff_sec: float = 5.0
    retry_backoff_max_sec: float = 300.0
    mt5_login: int = 0
    mt5_password: str = ""
    mt5_server: str = ""
    log_level: str = "INFO"
    log_file: str | None = None


def _enforce_0600(path: Path) -> None:
    try:
        mode = path.stat().st_mode
        if mode & 0o077:
            os.chmod(path, 0o600)
    except OSError:
        pass


def load_config(path: Path) -> AgentConfig:
    if not path.exists():
        raise ConfigError(
            f"Config file not found: {path}\n"
            "Copy mt5-agent.example.toml, set server_url + token, and chmod 600."
        )
    _enforce_0600(path)
    if tomllib is None:
        raise ConfigError("Python 3.11+ required (tomllib).")

    with path.open("rb") as fh:
        data = tomllib.load(fh)

    server_url = str(data.get("server_url", "")).rstrip("/")
    token = str(data.get("token", ""))
    if not server_url:
        raise ConfigError("server_url is required (e.g. https://riskguard.example.com).")
    if not server_url.startswith("https://"):
        raise ConfigError("server_url MUST use HTTPS — the token travels in that request.")
    if not token.startswith("rgmt5_"):
        raise ConfigError("token must be the connection token from the MT5 Connection Center (starts with rgmt5_).")

    return AgentConfig(
        server_url=server_url,
        token=token,
        sync_interval_sec=max(10, int(data.get("sync_interval_sec", 60))),
        history_days=max(1, int(data.get("history_days", 90))),
        candle_limit=max(50, int(data.get("candle_limit", 500))),
        timeframes=[str(t).upper() for t in data.get("timeframes", ["M5", "M15", "H1", "H4", "D1"])],
        symbol_map_rules=[str(r) for r in data.get("symbol_map_rules", [])],
        request_timeout_sec=int(data.get("request_timeout_sec", 30)),
        max_retries=int(data.get("max_retries", 4)),
        retry_backoff_sec=float(data.get("retry_backoff_sec", 5.0)),
        retry_backoff_max_sec=float(data.get("retry_backoff_max_sec", 300.0)),
        mt5_login=int(data.get("mt5_login", 0) or 0),
        mt5_password=str(data.get("mt5_password", "")),
        mt5_server=str(data.get("mt5_server", "")),
        log_level=str(data.get("log_level", "INFO")).upper(),
        log_file=data.get("log_file"),
    )
