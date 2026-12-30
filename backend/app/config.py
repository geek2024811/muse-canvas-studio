from __future__ import annotations

import os
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

APP_VERSION = "1.6.0"

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("MUSE_CANVAS_DATA_DIR", str(ROOT_DIR / "data")))
ASSETS_DIR = DATA_DIR / "assets"
EXPORTS_DIR = DATA_DIR / "exports"
LOGS_DIR = DATA_DIR / "logs"
DB_PATH = DATA_DIR / "muse_canvas.db"
FRONTEND_DIST_DIR = ROOT_DIR / "frontend" / "dist"


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    LOGS_DIR.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def get_git_commit() -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(ROOT_DIR),
            stderr=subprocess.DEVNULL,
            timeout=2,
            text=True,
        ).strip()
        return out or "local"
    except Exception:
        return "local"


def find_ffmpeg() -> str | None:
    env_bin = os.environ.get("FFMPEG_BIN", "").strip()
    if env_bin and Path(env_bin).is_file():
        return env_bin
    sys_bin = shutil.which("ffmpeg")
    if sys_bin:
        return sys_bin
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).is_file():
            return exe
    except Exception:
        pass
    return None
