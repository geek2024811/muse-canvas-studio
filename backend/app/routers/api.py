from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..config import ASSETS_DIR, ensure_dirs, find_ffmpeg
from ..db import database as db
from ..engine.dag_runner import ORCHESTRATOR
from ..media.processor import extract_video_thumbnail, probe_media_metadata
from ..providers.muse2api_client import Muse2ApiClient, Muse2ApiError

router = APIRouter(prefix="/api")


class ProjectCreateReq(BaseModel):
    name: str
    template_type: str = "street_dance"
    graph_json: dict[str, Any]


class ProjectUpdateReq(BaseModel):
    name: str | None = None
    graph_json: dict[str, Any] | None = None
    bump_version: bool = True


class StartRunReq(BaseModel):
    mode: str | None = None
    target_node_id: str | None = None
    graph_json: dict[str, Any] | None = None


class ApprovePickReq(BaseModel):
    selected_candidate_id: str


class PoolConfigReq(BaseModel):
    mode: str | None = None
    mock_account_count: int | None = None
    muse2api_base_url: str | None = None
    muse2api_api_key: str | None = None
    muse2api_concurrency: int | None = None


class TestConnReq(BaseModel):
    base_url: str | None = None
    api_key: str | None = None


class AddAccountReq(BaseModel):
    label: str | None = None
    cookie_header: str | None = None
    batch: str | None = None
    proxy_server: str | None = None


class PatchAccountReq(BaseModel):
    label: str | None = None
    enabled: bool | None = None
    proxy_server: str | None = None


class AddProviderReq(BaseModel):
    name: str
    base_url: str
    api_key: str
    models: list[str]


@router.get("/health")
async def health():
    ffmpeg = find_ffmpeg()
    return {"status": "ok", "ffmpeg_available": bool(ffmpeg), "ffmpeg_path": ffmpeg}


# ---------------- Projects ----------------
@router.get("/projects")
async def list_projects():
    return {"projects": await db.list_projects()}


@router.get("/projects/{project_id}")
async def get_project(project_id: str):
    proj = await db.get_project(project_id)
    if not proj:
        raise HTTPException(404, "项目不存在")
    return proj


@router.post("/projects")
async def create_project(req: ProjectCreateReq):
    return await db.create_project(req.name, req.template_type, req.graph_json)


@router.put("/projects/{project_id}")
async def update_project(project_id: str, req: ProjectUpdateReq):
    updated = await db.update_project(
        project_id, name=req.name, graph_json=req.graph_json, bump_version=req.bump_version
    )
    if not updated:
        raise HTTPException(404, "项目不存在")
    return updated


@router.delete("/projects/{project_id}")
async def delete_project(project_id: str):
    await db.delete_project(project_id)
    return {"ok": True}


# ---------------- Runs & SSE ----------------
@router.post("/projects/{project_id}/runs")
async def start_run(project_id: str, req: StartRunReq):
    proj = await db.get_project(project_id)
    if not proj:
        raise HTTPException(404, "项目不存在")
    graph = req.graph_json or proj["graph_json"]
    return await ORCHESTRATOR.start_run(
        project_id=project_id,
        graph_json=graph,
        mode=req.mode,
        target_node_id=req.target_node_id,
    )


@router.get("/projects/{project_id}/active-run")
async def get_project_active_run(project_id: str):
    run = await db.get_active_run_for_project(project_id)
    if not run:
        return {"run": None}
    # Ensure it's actually live in memory (not orphaned from an older process restart)
    if run["id"] not in ORCHESTRATOR.active_runs:
        return {"run": None}
    return {"run": run}


@router.get("/runs/{run_id}")
async def get_run(run_id: str):
    run = await db.get_run(run_id)
    if not run:
        raise HTTPException(404, "运行记录不存在")
    nodes = await db.get_run_nodes(run_id)
    return {"run": run, "nodes": nodes}


@router.post("/runs/{run_id}/stop")
async def stop_run(run_id: str):
    ok = await ORCHESTRATOR.stop_run(run_id)
    return {"ok": ok}


@router.post("/runs/{run_id}/nodes/{node_id}/approve")
async def approve_pick(run_id: str, node_id: str, req: ApprovePickReq):
    ok = await ORCHESTRATOR.approve_pick(run_id, node_id, req.selected_candidate_id)
    if not ok:
        raise HTTPException(409, "当前节点未处于待选图状态或运行已结束")
    return {"ok": True}


@router.get("/runs/{run_id}/events")
async def run_events(run_id: str):
    ctx = ORCHESTRATOR.active_runs.get(run_id)

    async def event_stream():
        # Push initial snapshot immediately
        run_row = await db.get_run(run_id)
        if run_row:
            yield f"data: {json.dumps({'type': 'run_update', 'run': run_row}, ensure_ascii=False)}\n\n"
        nodes_map = await db.get_run_nodes(run_id)
        for nid, nitem in nodes_map.items():
            payload = {
                "type": "node_update",
                "run_id": run_id,
                "node_id": nid,
                "status": nitem["status"],
                "progress": nitem["progress"],
                "status_message": nitem.get("status_message"),
                "queue_reason": nitem.get("queue_reason"),
                "account_id": nitem.get("account_id"),
                "account_label": nitem.get("account_label"),
                "error": nitem.get("error"),
                "output": nitem.get("output"),
            }
            yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

        if not ctx or (run_row and run_row["status"] in ("completed", "failed", "cancelled")):
            return

        q = ctx.subscribe()
        try:
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                    if ev.get("type") == "run_update" and ev.get("run", {}).get("status") in (
                        "completed",
                        "failed",
                        "cancelled",
                    ):
                        break
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            ctx.unsubscribe(q)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------- Pool & Muse2API ----------------
async def _build_pool_response() -> dict[str, Any]:
    cfg = await db.get_pool_settings()
    providers = await db.list_external_providers(include_secret=False)
    ffmpeg = find_ffmpeg()

    connected = False
    muse_error: str | None = None
    accounts: list[dict[str, Any]] = []

    if cfg.get("muse2api_base_url"):
        client = Muse2ApiClient(cfg["muse2api_base_url"], cfg.get("muse2api_api_key", ""))
        try:
            res = await client.list_accounts()
            accounts = res.get("accounts") or []
            connected = True
        except Exception as exc:
            muse_error = str(exc)[:180]

    return {
        "mode": cfg.get("mode", "mock"),
        "mock_account_count": int(cfg.get("mock_account_count", 1)),
        "muse2api_base_url": cfg.get("muse2api_base_url", "http://127.0.0.1:18610"),
        "muse2api_api_key_set": bool(cfg.get("muse2api_api_key")),
        "muse2api_connected": connected,
        "muse2api_concurrency": int(cfg.get("muse2api_concurrency", 3)),
        "muse2api_error": muse_error,
        "ffmpeg_available": bool(ffmpeg),
        "ffmpeg_path": ffmpeg,
        "accounts": accounts,
        "external_providers": providers,
    }


@router.get("/pool/config")
async def get_pool_config():
    return await _build_pool_response()


@router.put("/pool/config")
async def update_pool_config(req: PoolConfigReq):
    await db.save_pool_settings(req.model_dump(exclude_none=True))
    return await _build_pool_response()


@router.post("/pool/muse2api/test")
async def test_muse2api(req: TestConnReq):
    cfg = await db.get_pool_settings()
    base_url = (req.base_url or cfg.get("muse2api_base_url") or "").strip()
    api_key = (req.api_key if req.api_key is not None and req.api_key.strip() else cfg.get("muse2api_api_key", ""))
    client = Muse2ApiClient(base_url, api_key)
    try:
        res = await client.list_accounts()
        return {"ok": True, "accounts_count": len(res.get("accounts") or [])}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:240]}


async def _get_muse_client() -> Muse2ApiClient:
    cfg = await db.get_pool_settings()
    return Muse2ApiClient(cfg.get("muse2api_base_url", "http://127.0.0.1:18610"), cfg.get("muse2api_api_key", ""))


@router.post("/pool/muse2api/accounts")
async def add_muse_account(req: AddAccountReq):
    client = await _get_muse_client()
    try:
        return await client.add_account(req.label, req.cookie_header, req.batch, req.proxy_server)
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.patch("/pool/muse2api/accounts/{aid}")
async def patch_muse_account(aid: str, req: PatchAccountReq):
    client = await _get_muse_client()
    try:
        return await client.patch_account(aid, req.label, req.enabled, req.proxy_server)
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.delete("/pool/muse2api/accounts/{aid}")
async def delete_muse_account(aid: str):
    client = await _get_muse_client()
    try:
        return await client.delete_account(aid)
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/pool/muse2api/accounts/{aid}/{action}")
async def muse_account_action(aid: str, action: str):
    client = await _get_muse_client()
    try:
        return await client.account_action(aid, action)
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/pool/muse2api/keepalive-all")
async def muse_keepalive_all():
    client = await _get_muse_client()
    try:
        return await client.keepalive_all()
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/pool/providers")
async def add_provider(req: AddProviderReq):
    return await db.create_external_provider(req.name, req.base_url, req.api_key, req.models)


@router.delete("/pool/providers/{pid}")
async def remove_provider(pid: str):
    await db.delete_external_provider(pid)
    return {"ok": True}


# ---------------- Assets ----------------
@router.get("/assets")
async def list_assets(project_id: str | None = None):
    return {"assets": await db.list_assets(project_id)}


@router.post("/assets/upload")
async def upload_asset(
    file: UploadFile = File(...),
    project_id: str | None = Form(default=None),
    source_node_id: str | None = Form(default=None),
):
    ensure_dirs()
    orig_name = Path(file.filename or "upload.bin").name
    ext = Path(orig_name).suffix.lower() or ".bin"
    ct = (file.content_type or "").lower()
    if ct.startswith("image/") or ext in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
        kind = "image"
    elif ct.startswith("video/") or ext in (".mp4", ".mov", ".webm"):
        kind = "video"
    elif ct.startswith("audio/") or ext in (".mp3", ".wav", ".m4a", ".aac"):
        kind = "audio"
    else:
        kind = "text"

    content = await file.read()
    if len(content) > 50 * 1024 * 1024:
        raise HTTPException(400, "单文件不能超过 50 MB")
    saved_name = f"up_{uuid.uuid4().hex[:8]}_{orig_name.replace(' ', '_')}"
    out_path = ASSETS_DIR / saved_name
    out_path.write_bytes(content)
    thumb_name: str | None = None
    if kind == "video":
        thumb = await asyncio.to_thread(extract_video_thumbnail, out_path)
        if thumb:
            thumb_name = thumb[0]
    meta = await asyncio.to_thread(probe_media_metadata, out_path, kind)
    created = await db.create_asset(
        kind=kind,
        filename=saved_name,
        file_path=str(out_path),
        size_bytes=len(content),
        project_id=project_id,
        source_node_id=source_node_id,
        thumbnail_path=thumb_name,
    )
    created.update(meta)
    return created


class CleanupAssetsReq(BaseModel):
    scope: str = "temp"  # 'temp' (split/keyframe/audio/mock) or 'generated' (all except user uploads up_*)


@router.post("/assets/cleanup")
async def cleanup_assets_endpoint(req: CleanupAssetsReq):
    scope = req.scope if req.scope in ("temp", "generated") else "temp"
    removed = await db.cleanup_assets(scope)
    freed_bytes = 0
    for item in removed:
        freed_bytes += int(item.get("size_bytes") or 0)
        fp = item.get("file_path")
        if fp:
            try:
                Path(fp).unlink(missing_ok=True)
            except Exception:
                pass
        tp = item.get("thumbnail_path")
        if tp:
            try:
                (ASSETS_DIR / tp).unlink(missing_ok=True)
            except Exception:
                pass
    return {"ok": True, "deleted_count": len(removed), "freed_bytes": freed_bytes, "scope": scope}


@router.delete("/assets/{asset_id}")
async def delete_asset(asset_id: str):
    removed = await db.delete_asset(asset_id)
    if removed and removed.get("file_path"):
        try:
            Path(removed["file_path"]).unlink(missing_ok=True)
        except Exception:
            pass
    return {"ok": True}


# ---------------- Tasks ----------------
@router.get("/tasks")
async def list_tasks(limit: int = 100):
    return {"tasks": await db.list_recent_tasks(limit)}


# ---------------- System Control ----------------
class ShutdownReq(BaseModel):
    stop_muse2api: bool = True


def _stop_windows_port_and_cdp(stop_muse2api: bool) -> None:
    if sys.platform != "win32":
        return
    if stop_muse2api:
        ps_cmd = (
            "$conn = Get-NetTCPConnection -LocalPort 18610 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; "
            "if ($conn) { Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue }; "
            "$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and ($_.CommandLine -match '--remote-debugging-port=19210') }; "
            "foreach ($p in $procs) { Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue }"
        )
        try:
            subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
                capture_output=True,
                timeout=8,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except Exception:
            pass


@router.post("/system/shutdown")
async def system_shutdown(req: ShutdownReq):
    async def _delayed_exit():
        await asyncio.sleep(0.45)
        await asyncio.to_thread(_stop_windows_port_and_cdp, req.stop_muse2api)
        os._exit(0)

    asyncio.create_task(_delayed_exit())
    return {"ok": True, "stop_muse2api": req.stop_muse2api}
