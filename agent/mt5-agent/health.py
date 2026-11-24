"""Optional localhost-only health endpoint (§14). Binds 127.0.0.1 by design —
never exposed to the network. Uses stdlib http.server (no extra deps)."""

from __future__ import annotations

import json
import logging
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

logger = logging.getLogger("mt5-agent.health")

_STATE: dict = {"last_cycle_ok": None, "last_cycle_at": None, "agent_version": "unknown"}


def serve_health_endpoint(port: int, state: dict) -> None:
    """Start a background thread serving GET /health on 127.0.0.1:<port>."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if self.path != "/health":
                self.send_response(404)
                self.end_headers()
                return
            body = json.dumps({
                "status": "ok",
                "agent_version": state.get("agent_version", "unknown"),
                "last_cycle_ok": state.get("last_cycle_ok"),
                "last_cycle_at": state.get("last_cycle_at"),
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # silence request logs
            return

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    logger.info("health endpoint on http://127.0.0.1:%d/health (localhost only)", port)
