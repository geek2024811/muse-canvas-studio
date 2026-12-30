from __future__ import annotations

import logging
import threading
from collections import deque
from datetime import datetime
from logging.handlers import RotatingFileHandler
from typing import Any

from .config import LOGS_DIR, ensure_dirs

_LOCK = threading.Lock()
_BUFFER: deque[dict[str, Any]] = deque(maxlen=600)
_INITIALIZED = False


class RingBufferHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = self.format(record)
            entry = {
                "ts": datetime.fromtimestamp(record.created).strftime("%H:%M:%S"),
                "iso": datetime.fromtimestamp(record.created).isoformat(timespec="seconds"),
                "level": record.levelname,
                "logger": record.name,
                "message": msg[:1200],
            }
            with _LOCK:
                _BUFFER.append(entry)
        except Exception:
            pass


def setup_logging() -> logging.Logger:
    global _INITIALIZED
    app_logger = logging.getLogger("muse_canvas")
    if _INITIALIZED:
        return app_logger

    ensure_dirs()
    log_file = LOGS_DIR / "studio.log"

    ring_handler = RingBufferHandler()
    ring_handler.setLevel(logging.INFO)
    ring_handler.setFormatter(logging.Formatter("%(message)s"))

    file_handler = RotatingFileHandler(
        log_file, maxBytes=2 * 1024 * 1024, backupCount=3, encoding="utf-8"
    )
    file_handler.setLevel(logging.INFO)
    file_handler.setFormatter(
        logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s", "%Y-%m-%d %H:%M:%S")
    )

    for name in ("muse_canvas", "uvicorn", "uvicorn.error", "uvicorn.access"):
        lg = logging.getLogger(name)
        lg.setLevel(logging.INFO)
        if not any(isinstance(h, RingBufferHandler) for h in lg.handlers):
            lg.addHandler(ring_handler)
        if not any(isinstance(h, RotatingFileHandler) for h in lg.handlers):
            lg.addHandler(file_handler)

    _INITIALIZED = True
    app_logger.info("MuseCanvas Studio 后台日志系统已就绪（持久化文件：%s）", log_file)
    return app_logger


def get_recent_logs(limit: int = 200, level: str = "ALL") -> list[dict[str, Any]]:
    lvl = (level or "ALL").upper()
    with _LOCK:
        items = list(_BUFFER)
    if lvl != "ALL":
        items = [x for x in items if x["level"] == lvl]
    return items[-max(1, min(600, limit)) :]


def clear_log_buffer() -> None:
    with _LOCK:
        _BUFFER.clear()
