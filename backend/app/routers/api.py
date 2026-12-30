from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..config import APP_VERSION, ASSETS_DIR, EXPORTS_DIR, LOGS_DIR, ensure_dirs, find_ffmpeg, get_git_commit
from ..db import database as db
from ..logging_buffer import clear_log_buffer, get_recent_logs
from ..engine.dag_runner import ORCHESTRATOR
from ..engine.prompt_matcher import generate_auto_remake_prompt, pick_external_vision_provider
from ..media.link_importer import LinkImportError, import_media_from_url
from ..media.novel_parser import (
    decode_text_bytes,
    extract_docx_text,
    load_novel_chapter,
    save_parsed_novel,
)
from ..media.processor import (
    extract_portrait_headshot,
    extract_video_thumbnail,
    file_to_data_url,
    generate_mock_image,
    probe_media_metadata,
    resolve_local_media_path,
)
from ..providers.muse2api_client import Muse2ApiClient, Muse2ApiError, openai_compat_chat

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
    reuse_completed: bool = False
    graph_json: dict[str, Any] | None = None


class ApprovePickReq(BaseModel):
    selected_candidate_id: str


class PoolConfigReq(BaseModel):
    mode: str | None = None
    mock_account_count: int | None = None
    muse2api_base_url: str | None = None
    muse2api_api_key: str | None = None
    muse2api_concurrency: int | None = None
    vision_model: str | None = None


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
    return {
        "status": "ok",
        "version": APP_VERSION,
        "commit": get_git_commit(),
        "ffmpeg_available": bool(ffmpeg),
        "ffmpeg_path": ffmpeg,
    }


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
class AutoPromptReq(BaseModel):
    graph_json: dict[str, Any] | None = None


@router.post("/projects/{project_id}/nodes/{node_id}/auto-prompt")
async def auto_match_node_prompt(project_id: str, node_id: str, req: AutoPromptReq):
    proj = await db.get_project(project_id)
    if not proj:
        raise HTTPException(404, "项目不存在")
    graph = req.graph_json or proj["graph_json"]
    nodes = graph.get("nodes") or []
    edges = graph.get("edges") or []
    node_map = {n["id"]: n for n in nodes}
    target = node_map.get(node_id)
    if not target:
        raise HTTPException(404, "节点不存在")

    parents_map: dict[str, list[str]] = {}
    for e in edges:
        parents_map.setdefault(e["target"], []).append(e["source"])

    visited: set[str] = set()
    stack = list(parents_map.get(node_id, []))
    ancestors: list[dict[str, Any]] = []
    while stack:
        cur = stack.pop()
        if cur in visited or cur not in node_map:
            continue
        visited.add(cur)
        ancestors.append(node_map[cur])
        stack.extend(parents_map.get(cur, []))

    tdata = target.get("data") or {}
    seg_idx = int(tdata.get("segmentIndex") or 1)
    src_video_path: Path | None = None
    src_frame_path: Path | None = None
    img_candidates: list[tuple[int, float, Path]] = []
    strip_audio = True

    def _anc_img_rank(nd: dict[str, Any]) -> tuple[int, float]:
        ad = nd.get("data") or {}
        cat = str(ad.get("assetCategory") or "").lower()
        ttl = str(ad.get("title") or "")
        pos_y = float((nd.get("position") or {}).get("y") or 0.0)
        if cat == "character" or any(k in ttl for k in ("人物", "主角", "角色", "定妆", "三视图")):
            return (0, pos_y)
        if cat == "scene" or any(k in ttl for k in ("场景", "背景", "环境")):
            return (2, pos_y)
        return (1, pos_y)

    for anc in ancestors:
        ad = anc.get("data") or {}
        ak = ad.get("kind")
        if ak == "split":
            strip_audio = bool(ad.get("stripAudio", True))
            shots = ad.get("shots") or []
            if shots:
                chosen = next((s for s in shots if s.get("index") == seg_idx), shots[0])
                if chosen.get("keyframe_url") and not src_frame_path:
                    src_frame_path = resolve_local_media_path(chosen["keyframe_url"])
                if chosen.get("video_url") and not src_video_path:
                    src_video_path = resolve_local_media_path(chosen["video_url"])
        elif ak == "asset":
            if ad.get("outputVideoUrl"):
                p = resolve_local_media_path(ad["outputVideoUrl"])
                if p and not src_video_path:
                    src_video_path = p
                if ad.get("previewUrl") and not src_frame_path:
                    src_frame_path = resolve_local_media_path(ad["previewUrl"])
            elif ad.get("previewUrl"):
                p = resolve_local_media_path(ad["previewUrl"])
                if p:
                    r0, r1 = _anc_img_rank(anc)
                    img_candidates.append((r0, r1, p))
        elif ak in ("pick", "image") and ad.get("previewUrl"):
            p = resolve_local_media_path(ad["previewUrl"])
            if p:
                r0, r1 = _anc_img_rank(anc)
                img_candidates.append((r0, r1, p))

    img_candidates.sort(key=lambda item: (item[0], item[1]))
    ordered_imgs: list[Path] = []
    for _, _, p in img_candidates:
        if p not in ordered_imgs:
            ordered_imgs.append(p)
    char_img_path = ordered_imgs[0] if ordered_imgs else None
    extra_img_paths = ordered_imgs[1:3]

    pool_cfg = await db.get_pool_settings()
    ext_provs = await db.list_external_providers(include_secret=True)
    ext_vision = pick_external_vision_provider(pool_cfg, ext_provs)
    muse_client = Muse2ApiClient(
        pool_cfg.get("muse2api_base_url", "http://127.0.0.1:18610"),
        pool_cfg.get("muse2api_api_key", ""),
    )
    return await generate_auto_remake_prompt(
        node_kind=tdata.get("kind") or "video",
        video_mode=tdata.get("videoMode") or "auto",
        swap_scope=tdata.get("swapScope") or "full",
        source_video_path=src_video_path,
        source_frame_path=src_frame_path,
        character_image_path=char_img_path,
        extra_image_paths=extra_img_paths,
        strip_audio=strip_audio and not bool(tdata.get("stripRefAudio", False)),
        mode=pool_cfg.get("mode", "mock"),
        muse_client=muse_client,
        external_provider=ext_vision,
        account_id=tdata.get("accountId"),
    )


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
        reuse_completed=req.reuse_completed,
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
        "vision_model": cfg.get("vision_model", "auto"),
        "muse2api_error": muse_error,
        "ffmpeg_available": bool(ffmpeg),
        "ffmpeg_path": ffmpeg,
        "app_version": APP_VERSION,
        "app_commit": get_git_commit(),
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


@router.post("/pool/providers/{pid}/test")
async def test_provider(pid: str):
    provs = await db.list_external_providers(include_secret=True)
    prov = next((p for p in provs if p["id"] == pid), None)
    if not prov:
        raise HTTPException(404, "未找到该外部模型供应商")
    model = (prov.get("models") or [""])[0]
    if not model:
        raise HTTPException(400, "该供应商未配置可用模型名")
    t0 = time.monotonic()
    try:
        reply = await openai_compat_chat(
            prov["base_url"], prov["api_key"], model, "请只回复：OK"
        )
        return {
            "ok": True,
            "model": model,
            "latency_ms": int((time.monotonic() - t0) * 1000),
            "reply": (reply or "").strip()[:80],
        }
    except Exception as exc:
        return {
            "ok": False,
            "model": model,
            "latency_ms": int((time.monotonic() - t0) * 1000),
            "error": str(exc)[:240],
        }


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
    category: str | None = Form(default=None),
    label: str | None = Form(default=None),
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
        category=category,
        label=label or Path(orig_name).stem[:60],
    )
    created.update(meta)
    return created


class UpdateAssetReq(BaseModel):
    category: str | None = None
    label: str | None = None


@router.patch("/assets/{asset_id}")
async def patch_asset(asset_id: str, req: UpdateAssetReq):
    updated = await db.update_asset(asset_id, category=req.category, label=req.label)
    if not updated:
        raise HTTPException(404, "未找到该素材")
    return updated


class ImportUrlReq(BaseModel):
    url_text: str
    project_id: str | None = None
    source_node_id: str | None = None


@router.post("/assets/import-url")
async def import_asset_from_url(req: ImportUrlReq):
    try:
        imported = await import_media_from_url(req.url_text)
    except LinkImportError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"链接解析异常：{str(exc)[:180]}") from exc

    out_path: Path = imported["file_path"]
    kind: str = imported["kind"]
    thumb_name: str | None = None
    if kind == "video":
        thumb = await asyncio.to_thread(extract_video_thumbnail, out_path)
        if thumb:
            thumb_name = thumb[0]
    meta = await asyncio.to_thread(probe_media_metadata, out_path, kind)
    created = await db.create_asset(
        kind=kind,
        filename=imported["filename"],
        file_path=str(out_path),
        size_bytes=imported["size_bytes"],
        project_id=req.project_id,
        source_node_id=req.source_node_id,
        thumbnail_path=thumb_name,
        category="source_video" if kind == "video" else None,
        label=(imported.get("title") or "").strip()[:60] or None,
    )
    created.update(meta)
    created["title"] = imported.get("title") or ""
    created["author"] = imported.get("author") or ""
    created["platform"] = imported.get("platform") or ""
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


class EnhancePortraitReq(BaseModel):
    aspect_ratio: str = "9:16"
    account_id: str | None = None


@router.post("/assets/{asset_id}/enhance-portrait")
async def enhance_asset_portrait_with_muse(asset_id: str, req: EnhancePortraitReq):
    """Send an imperfect/landscape/side/blurry photo to Muse Image 2.0 to generate a clean vertical front-facing studio anchor portrait."""
    existing = await db.get_asset(asset_id)
    if not existing or not existing.get("file_path"):
        raise HTTPException(404, "未找到该素材文件")
    src_path = Path(existing["file_path"])
    if not src_path.is_file():
        raise HTTPException(404, "素材文件已不存在")
    if existing.get("kind") != "image":
        raise HTTPException(400, "仅支持对图片素材进行 AI 定妆精修")

    pool_cfg = await db.get_pool_settings()
    base_label = (existing.get("label") or Path(existing["filename"]).stem)[:30]
    if pool_cfg.get("mode") == "mock":
        fname, out_path, size_bytes, meta = await asyncio.to_thread(extract_portrait_headshot, src_path)
        created = await db.create_asset(
            kind="image",
            filename=fname,
            file_path=str(out_path),
            size_bytes=size_bytes,
            project_id=existing.get("project_id"),
            source_node_id=existing.get("source_node_id"),
            category="character",
            label=f"{base_label} · 定妆照",
        )
        created.update(meta)
        created["enhanced_by"] = "mock_crop"
        return created

    client = Muse2ApiClient(
        pool_cfg.get("muse2api_base_url", "http://127.0.0.1:18610"),
        pool_cfg.get("muse2api_api_key", ""),
    )
    ref_url = file_to_data_url(src_path, max_bytes=2_500_000)
    prompt = (
        "基于 @Image1 中的人物，生成一张用于视频换角参考的高清竖屏正面肩部以上半身定妆特写照。"
        "严格保持 @Image1 人物的真实五官脸型、眼神神态、发型与所穿服装的款式颜色不变；"
        "将构图调整为正面平视近景特写（头部与肩部占画面主体），自然柔和均匀打光，五官清晰锐利，干净简洁虚化背景，"
        "彻底去除任何遮挡物、杂乱背景、文字水印与拼图边框。"
    )
    try:
        fname, out_path, size_bytes, acc_id = await client.generate_image_async(
            prompt=prompt,
            aspect_ratio=req.aspect_ratio or "9:16",
            ref_data_urls=[ref_url],
            model="muse-image-2.0",
            account_id=req.account_id,
        )
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc

    meta = await asyncio.to_thread(probe_media_metadata, out_path, "image")
    created = await db.create_asset(
        kind="image",
        filename=fname,
        file_path=str(out_path),
        size_bytes=size_bytes,
        project_id=existing.get("project_id"),
        source_node_id=existing.get("source_node_id"),
        category="character",
        label=f"{base_label} · 定妆照",
    )
    created.update(meta)
    created["enhanced_by"] = f"muse-image-2.0 ({acc_id or 'auto'})"
    return created


class ThreeViewReq(BaseModel):
    aspect_ratio: str = "16:9"
    label: str | None = None
    account_id: str | None = None


@router.post("/assets/{asset_id}/generate-three-view")
async def generate_asset_three_view(asset_id: str, req: ThreeViewReq):
    """Use Muse Image 2.0 to turn a character photo into a standard Front/Side/Back 3-view character turnaround sheet."""
    existing = await db.get_asset(asset_id)
    if not existing or not existing.get("file_path"):
        raise HTTPException(404, "未找到该素材文件")
    src_path = Path(existing["file_path"])
    if not src_path.is_file():
        raise HTTPException(404, "素材文件已不存在")
    if existing.get("kind") != "image":
        raise HTTPException(400, "仅支持基于图片生成人物三视图")

    base_label = (req.label or existing.get("label") or Path(existing["filename"]).stem)[:28]
    pool_cfg = await db.get_pool_settings()
    if pool_cfg.get("mode") == "mock":
        fname, out_path, size_bytes = await asyncio.to_thread(
            generate_mock_image,
            f"{base_label} 标准三视图（正面 / 侧面 / 背面）",
            0,
            req.aspect_ratio or "16:9",
        )
        meta = await asyncio.to_thread(probe_media_metadata, out_path, "image")
        created = await db.create_asset(
            kind="image",
            filename=fname,
            file_path=str(out_path),
            size_bytes=size_bytes,
            project_id=existing.get("project_id"),
            source_node_id=existing.get("source_node_id"),
            category="character",
            label=f"{base_label} · 三视图",
        )
        created.update(meta)
        created["enhanced_by"] = "mock_3view"
        return created

    client = Muse2ApiClient(
        pool_cfg.get("muse2api_base_url", "http://127.0.0.1:18610"),
        pool_cfg.get("muse2api_api_key", ""),
    )
    ref_url = file_to_data_url(src_path, max_bytes=2_500_000)
    prompt = (
        "基于 @Image1 中的人物，生成一张专业电影级角色设定标准三视图（角色参考表）："
        "在干净统一的纯浅灰棚拍无杂物背景上，横向并排完整展示同一位人物的【正面全身站姿】【正侧面全身站姿】【背面全身站姿】三个标准视角。"
        "严格保持 @Image1 的真实五官脸型、发型发色、身材比例、服装款式配色与鞋履细节在三个视角下 100% 高度统一一致；"
        "自然均匀柔和影棚打光，头顶脚底完整不裁切，无文字、无标注、无水印、无外框。"
    )
    try:
        fname, out_path, size_bytes, acc_id = await client.generate_image_async(
            prompt=prompt,
            aspect_ratio=req.aspect_ratio or "16:9",
            ref_data_urls=[ref_url],
            model="muse-image-2.0",
            account_id=req.account_id,
        )
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc

    meta = await asyncio.to_thread(probe_media_metadata, out_path, "image")
    created = await db.create_asset(
        kind="image",
        filename=fname,
        file_path=str(out_path),
        size_bytes=size_bytes,
        project_id=existing.get("project_id"),
        source_node_id=existing.get("source_node_id"),
        category="character",
        label=f"{base_label} · 三视图",
    )
    created.update(meta)
    created["enhanced_by"] = f"muse-image-2.0 ({acc_id or 'auto'})"
    return created


class GenerateSceneReq(BaseModel):
    prompt: str
    aspect_ratio: str = "9:16"
    label: str | None = None
    project_id: str | None = None
    account_id: str | None = None


@router.post("/assets/generate-scene")
async def generate_scene_asset(req: GenerateSceneReq):
    """Generate a clean character-free environment/scene anchor image with Muse Image 2.0 and store it in the Scene Library."""
    desc = (req.prompt or "").strip()
    if not desc:
        raise HTTPException(400, "请输入场景画面描述")
    clean_label = (req.label or desc[:24]).strip()
    pool_cfg = await db.get_pool_settings()

    if pool_cfg.get("mode") == "mock":
        fname, out_path, size_bytes = await asyncio.to_thread(
            generate_mock_image,
            f"场景库 · {desc}",
            1,
            req.aspect_ratio or "9:16",
        )
        meta = await asyncio.to_thread(probe_media_metadata, out_path, "image")
        created = await db.create_asset(
            kind="image",
            filename=fname,
            file_path=str(out_path),
            size_bytes=size_bytes,
            project_id=req.project_id,
            category="scene",
            label=clean_label,
        )
        created.update(meta)
        created["generated_by"] = "mock_scene"
        return created

    client = Muse2ApiClient(
        pool_cfg.get("muse2api_base_url", "http://127.0.0.1:18610"),
        pool_cfg.get("muse2api_api_key", ""),
    )
    full_prompt = (
        f"电影级空镜场景设定概念图（纯环境底图，画面中严禁出现任何人物或路人）：{desc}。"
        "构图稳定大气、透视准确、光影质感真实、细节丰富清晰，适合作为 AI 短剧视频固定背景参考图，无文字水印。"
    )
    try:
        fname, out_path, size_bytes, acc_id = await client.generate_image_async(
            prompt=full_prompt,
            aspect_ratio=req.aspect_ratio or "9:16",
            model="muse-image-2.0",
            account_id=req.account_id,
        )
    except Muse2ApiError as exc:
        raise HTTPException(502, str(exc)) from exc

    meta = await asyncio.to_thread(probe_media_metadata, out_path, "image")
    created = await db.create_asset(
        kind="image",
        filename=fname,
        file_path=str(out_path),
        size_bytes=size_bytes,
        project_id=req.project_id,
        category="scene",
        label=clean_label,
    )
    created.update(meta)
    created["generated_by"] = f"muse-image-2.0 ({acc_id or 'auto'})"
    return created


@router.post("/assets/{asset_id}/extract-headshot")
async def extract_asset_headshot(asset_id: str):
    existing = await db.get_asset(asset_id)
    if not existing or not existing.get("file_path"):
        raise HTTPException(404, "未找到该素材文件")
    src_path = Path(existing["file_path"])
    if not src_path.is_file():
        raise HTTPException(404, "素材文件已不存在")
    if existing.get("kind") != "image":
        raise HTTPException(400, "仅支持对图片素材提取正脸特写")

    base_label = (existing.get("label") or Path(existing["filename"]).stem)[:30]
    fname, out_path, size_bytes, meta = await asyncio.to_thread(extract_portrait_headshot, src_path)
    created = await db.create_asset(
        kind="image",
        filename=fname,
        file_path=str(out_path),
        size_bytes=size_bytes,
        project_id=existing.get("project_id"),
        source_node_id=existing.get("source_node_id"),
        category="character",
        label=f"{base_label} · 裁切定妆",
    )
    created.update(meta)
    return created


# ---------------- Novels (Upload + Chapter Split) ----------------
@router.post("/novels/parse")
async def parse_novel_endpoint(
    file: UploadFile | None = File(default=None),
    raw_text: str | None = Form(default=None),
    title: str | None = Form(default=None),
):
    text_body = ""
    novel_title = (title or "").strip()
    if file is not None:
        raw_bytes = await file.read()
        if len(raw_bytes) > 25 * 1024 * 1024:
            raise HTTPException(400, "小说文档大小不能超过 25 MB")
        orig_name = Path(file.filename or "novel.txt").name
        ext = Path(orig_name).suffix.lower()
        if not novel_title:
            novel_title = Path(orig_name).stem
        if ext == ".docx":
            try:
                text_body = await asyncio.to_thread(extract_docx_text, raw_bytes)
            except ValueError as exc:
                raise HTTPException(400, str(exc)) from exc
        elif ext in (".txt", ".md", ".markdown", ".text", ""):
            text_body = await asyncio.to_thread(decode_text_bytes, raw_bytes)
        else:
            raise HTTPException(400, f"暂不支持 {ext} 格式，请上传 .txt / .md / .docx 小说文件")
    elif raw_text:
        text_body = raw_text
        if not novel_title:
            novel_title = "粘贴小说文稿"
    else:
        raise HTTPException(400, "请上传小说文件（.txt/.md/.docx）或粘贴小说正文")

    try:
        return await asyncio.to_thread(save_parsed_novel, novel_title, text_body)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/novels/{novel_id}/chapters/{chapter_index}")
async def get_novel_chapter_endpoint(novel_id: str, chapter_index: int):
    try:
        return await asyncio.to_thread(load_novel_chapter, novel_id, chapter_index)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    except IndexError as exc:
        raise HTTPException(404, str(exc)) from exc


class LocalFilesReq(BaseModel):
    urls: list[str]
    folder_label: str | None = None


def _resolve_safe_media_files(urls: list[str]) -> list[Path]:
    resolved: list[Path] = []
    for u in (urls or [])[:20]:
        p = resolve_local_media_path(u)
        if p and p.is_file() and p not in resolved:
            resolved.append(p)
    return resolved


@router.post("/assets/copy-files-clipboard")
async def copy_assets_to_clipboard(req: LocalFilesReq):
    """Put one or more local media files into the Windows system clipboard (CF_HDROP) for Ctrl+V into X/apps."""
    if sys.platform != "win32":
        raise HTTPException(400, "系统多文件剪贴板仅支持本机 Windows，请改用「一键打包下载 ZIP」")
    paths = _resolve_safe_media_files(req.urls)
    if not paths:
        raise HTTPException(404, "未找到可复制的本地图片文件")

    def _set_win_clipboard(file_paths: list[Path]) -> None:
        env = dict(os.environ)
        env["MUSE_CLIP_PATHS"] = json.dumps([str(p) for p in file_paths], ensure_ascii=False)
        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$arr = ConvertFrom-Json $env:MUSE_CLIP_PATHS; "
            "$col = New-Object System.Collections.Specialized.StringCollection; "
            "foreach ($item in $arr) { [void]$col.Add([string]$item) }; "
            "[System.Windows.Forms.Clipboard]::SetFileDropList($col)"
        )
        res = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if res.returncode != 0:
            raise RuntimeError((res.stderr or res.stdout or "Clipboard error").strip()[:200])

    try:
        await asyncio.to_thread(_set_win_clipboard, paths)
    except Exception as exc:
        raise HTTPException(500, f"写入系统剪贴板失败：{exc}") from exc

    return {"ok": True, "count": len(paths), "files": [p.name for p in paths]}


@router.post("/assets/open-folder")
async def open_assets_folder(req: LocalFilesReq):
    """Stage the ordered slice files into a clean dedicated folder and open it in Windows Explorer (ready for Ctrl+A drag)."""
    if sys.platform != "win32":
        raise HTTPException(400, "打开本地文件夹仅支持本机 Windows，请改用「一键打包下载 ZIP」")
    paths = _resolve_safe_media_files(req.urls)
    if not paths:
        raise HTTPException(404, "未找到本地素材文件")

    import hashlib
    import shutil

    def _stage_and_open(file_paths: list[Path]) -> str:
        if len(file_paths) == 1:
            subprocess.Popen(
                ["explorer.exe", f"/select,{str(file_paths[0])}"],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return str(file_paths[0].parent)

        sig = hashlib.md5("|".join(str(p) for p in file_paths).encode("utf-8")).hexdigest()[:8]
        stage_dir = EXPORTS_DIR / f"slices_{sig}"
        stage_dir.mkdir(parents=True, exist_ok=True)
        # Keep only the exact ordered 01..N slices inside this folder so Ctrl+A selects ONLY these files in order
        for old in stage_dir.iterdir():
            if old.is_file():
                old.unlink(missing_ok=True)
        for idx, p in enumerate(file_paths, start=1):
            ext = p.suffix or ".png"
            dst = stage_dir / f"{idx:02d}_panel{ext}"
            shutil.copy2(p, dst)
        subprocess.Popen(
            ["explorer.exe", str(stage_dir)],
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return str(stage_dir)

    try:
        folder = await asyncio.to_thread(_stage_and_open, paths)
    except Exception as exc:
        raise HTTPException(500, f"打开本地文件夹失败：{exc}") from exc

    return {"ok": True, "count": len(paths), "folder": folder}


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


@router.get("/system/logs")
async def get_system_logs(limit: int = 200, level: str = "ALL", include_noisy: bool = False):
    return {
        "version": APP_VERSION,
        "commit": get_git_commit(),
        "log_file": str(LOGS_DIR / "studio.log"),
        "logs": get_recent_logs(limit=limit, level=level, include_noisy=include_noisy),
    }


@router.post("/system/logs/clear")
async def clear_system_logs():
    clear_log_buffer()
    return {"ok": True}


@router.post("/system/shutdown")
async def system_shutdown(req: ShutdownReq):
    async def _delayed_exit():
        await asyncio.sleep(0.45)
        await asyncio.to_thread(_stop_windows_port_and_cdp, req.stop_muse2api)
        os._exit(0)

    asyncio.create_task(_delayed_exit())
    return {"ok": True, "stop_muse2api": req.stop_muse2api}
