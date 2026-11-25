"""
Outbound-HTTPS sync client (§14/§17): handshake + push with retry/backoff,
token auth, timeouts. No inbound ports are ever opened.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

logger = logging.getLogger("mt5-agent.sync")


class SyncClient:
    def __init__(self, server_url: str, token: str, timeout_sec: int = 30, max_retries: int = 4, backoff_sec: float = 5.0):
        self._base = server_url.rstrip("/")
        self._token = token
        self._timeout = timeout_sec
        self._max_retries = max_retries
        self._backoff = backoff_sec

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"}

    def handshake(self, terminal_info: dict | None, agent_version: str) -> dict:
        """POST /api/mt5/agent/handshake — retries on transient failures."""
        payload = {"agent_version": agent_version, "terminal": terminal_info or None}
        return self._post("/api/mt5/agent/handshake", payload, expected=range(200, 300))

    def push(self, payload: dict, kind: str = "INCREMENTAL") -> dict:
        """POST /api/mt5/agent/sync — idempotent push with retries."""
        body = {**payload, "sync_kind": kind}
        return self._post("/api/mt5/agent/sync", body, expected=range(200, 300))

    def _post(self, path: str, payload: dict, expected: range) -> dict:
        last_error: str = "no attempt made"
        for attempt in range(1, self._max_retries + 1):
            try:
                with httpx.Client(timeout=self._timeout, headers=self._headers()) as client:
                    resp = client.post(f"{self._base}{path}", json=payload)
                if resp.status_code in expected:
                    return resp.json()
                if resp.status_code in (401, 403):
                    # Token invalid/revoked — retrying will not help.
                    raise RuntimeError(f"Authentication rejected by the server ({resp.status_code}) — rotate the token in the MT5 Connection Center.")
                if resp.status_code == 409:
                    # Overlapping sync — treat as success for this cycle.
                    logger.info("server reported a sync already running (409) — skipping")
                    return {"ok": True, "skipped": True}
                if resp.status_code == 429:
                    last_error = "rate limited (429)"
                else:
                    last_error = f"HTTP {resp.status_code}: {resp.text[:200]}"
            except httpx.HTTPError as e:
                last_error = f"network error: {e.__class__.__name__}"
            if attempt < self._max_retries:
                sleep_for = self._backoff * (2 ** (attempt - 1))
                logger.warning("push attempt %d/%d failed (%s) — retrying in %.0fs", attempt, self._max_retries, last_error, sleep_for)
                time.sleep(sleep_for)
        logger.error("giving up after %d attempts: %s", self._max_retries, last_error)
        return {"ok": False, "error": last_error}
