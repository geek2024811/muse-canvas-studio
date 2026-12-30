from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import APP_VERSION, ASSETS_DIR, EXPORTS_DIR, FRONTEND_DIST_DIR, ensure_dirs
from .db.database import init_db
from .logging_buffer import setup_logging
from .routers.api import router as api_router


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_dirs()
    setup_logging()
    await init_db()
    yield


app = FastAPI(title="MuseCanvas Studio API", version=APP_VERSION, lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router)

ensure_dirs()
app.mount("/media/assets", StaticFiles(directory=str(ASSETS_DIR)), name="media_assets")
app.mount("/media/exports", StaticFiles(directory=str(EXPORTS_DIR)), name="media_exports")

# Serve production frontend build if present
if FRONTEND_DIST_DIR.is_dir():
    assets_sub = FRONTEND_DIST_DIR / "assets"
    if assets_sub.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_sub)), name="frontend_assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        candidate = FRONTEND_DIST_DIR / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(
            FRONTEND_DIST_DIR / "index.html",
            headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        )
