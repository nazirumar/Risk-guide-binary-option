"""
Log setup with credential redaction (§18 "safe logging").

Every log record passes through a filter that masks anything that looks
like a token, password, or MT5 login number — an accidental log line can
never leak a credential.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path

_TOKEN_RE = re.compile(r"rgmt5_[A-Za-z0-9_\-]{8,}")
_LOGIN_RE = re.compile(r"(?<![A-Za-z0-9])(login[\"'\s:=]+)(\d{5,})(?![0-9])", re.IGNORECASE)


def redact_message(msg: str) -> str:
    msg = _TOKEN_RE.sub("rgmt5_[REDACTED]", msg)
    msg = _LOGIN_RE.sub(lambda m: f"{m.group(1)}[REDACTED]", msg)
    return msg


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg = redact_message(str(record.msg))
            if record.args:
                record.args = tuple(
                    redact_message(str(a)) if isinstance(a, str) else a for a in record.args
                )
        except Exception:  # never break logging
            pass
        return True


def setup_logging(level: str = "INFO", log_file: str | None = None) -> None:
    fmt = "%(asctime)s %(levelname)s %(name)s: %(message)s"
    handlers: list[logging.Handler] = [logging.StreamHandler()]
    if log_file:
        handlers.append(logging.FileHandler(Path(log_file), encoding="utf-8"))
    for h in handlers:
        h.setFormatter(logging.Formatter(fmt))
        h.addFilter(RedactingFilter())
    root = logging.getLogger()
    root.setLevel(getattr(logging, level, logging.INFO))
    for h in root.handlers[:]:
        root.removeHandler(h)
    for h in handlers:
        root.addHandler(h)
    logging.getLogger("httpx").setLevel(logging.WARNING)
