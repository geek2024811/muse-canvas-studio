from __future__ import annotations

import asyncio
import json
import uuid
import weakref
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

import aiosqlite

from ..config import DB_PATH, ensure_dirs

_WRITE_LOCKS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    weakref.WeakKeyDictionary()
)


def _get_write_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _WRITE_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _WRITE_LOCKS[loop] = lock
    return lock


@asynccontextmanager
async def open_db(write: bool = False):
    if write:
        async with _get_write_lock():
            async with aiosqlite.connect(DB_PATH, timeout=30.0) as db:
                await db.execute("PRAGMA busy_timeout=15000")
                await db.execute("PRAGMA synchronous=NORMAL")
                yield db
    else:
        async with aiosqlite.connect(DB_PATH, timeout=30.0) as db:
            await db.execute("PRAGMA busy_timeout=15000")
            yield db

DEFAULT_POOL_SETTINGS: dict[str, Any] = {
    "mode": "mock",
    "mock_account_count": 1,
    "muse2api_base_url": "http://127.0.0.1:18610",
    "muse2api_api_key": "",
    "muse2api_concurrency": 3,
    "vision_model": "auto",
}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clip_str(val: str | None, limit: int = 500) -> str | None:
    if not isinstance(val, str):
        return val
    return val if len(val) <= limit else val[:limit] + "... (已截断)"


async def init_db() -> None:
    ensure_dirs()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.executescript(
            """
            PRAGMA journal_mode=WAL;

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                template_type TEXT NOT NULL DEFAULT 'street_dance',
                current_version INTEGER NOT NULL DEFAULT 1,
                graph_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS canvas_snapshots (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                version INTEGER NOT NULL,
                graph_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workflow_runs (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                status TEXT NOT NULL,
                mode TEXT NOT NULL,
                completed_nodes INTEGER NOT NULL DEFAULT 0,
                total_nodes INTEGER NOT NULL DEFAULT 0,
                active_node_id TEXT,
                active_node_title TEXT,
                active_message TEXT,
                waiting_approval_node_id TEXT,
                started_at TEXT NOT NULL,
                finished_at TEXT
            );

            CREATE TABLE IF NOT EXISTS node_executions (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                node_id TEXT NOT NULL,
                node_title TEXT NOT NULL,
                node_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                account_id TEXT,
                account_label TEXT,
                status_message TEXT,
                queue_reason TEXT,
                error TEXT,
                progress INTEGER NOT NULL DEFAULT 0,
                output_json TEXT,
                upstream_task_id TEXT,
                started_at TEXT,
                finished_at TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY,
                project_id TEXT,
                kind TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT '',
                label TEXT,
                filename TEXT NOT NULL,
                file_path TEXT NOT NULL,
                thumbnail_path TEXT,
                source_node_id TEXT,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS external_providers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'openai_compat',
                base_url TEXT NOT NULL,
                api_key TEXT NOT NULL,
                models_json TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );
            """
        )
        await db.commit()
        # Safe additive migrations for existing SQLite databases
        cur = await db.execute("PRAGMA table_info(assets)")
        cols = {row[1] for row in await cur.fetchall()}
        if "category" not in cols:
            await db.execute("ALTER TABLE assets ADD COLUMN category TEXT NOT NULL DEFAULT ''")
        if "label" not in cols:
            await db.execute("ALTER TABLE assets ADD COLUMN label TEXT")
        await db.commit()


# ---------------- Settings ----------------
async def get_pool_settings() -> dict[str, Any]:
    async with open_db(write=False) as db:
        cur = await db.execute("SELECT value_json FROM settings WHERE key = 'pool'")
        row = await cur.fetchone()
    merged = dict(DEFAULT_POOL_SETTINGS)
    if row:
        try:
            merged.update(json.loads(row[0]))
        except Exception:
            pass
    return merged


async def save_pool_settings(patch: dict[str, Any]) -> dict[str, Any]:
    current = await get_pool_settings()
    for k, v in patch.items():
        if v is not None:
            current[k] = v
    async with open_db(write=True) as db:
        await db.execute(
            "INSERT INTO settings (key, value_json) VALUES ('pool', ?) "
            "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            (json.dumps(current, ensure_ascii=False),),
        )
        await db.commit()
    return current


# ---------------- External Providers ----------------
async def list_external_providers(include_secret: bool = False) -> list[dict[str, Any]]:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM external_providers ORDER BY created_at DESC")
        rows = await cur.fetchall()
    out = []
    for r in rows:
        key = r["api_key"] or ""
        masked = f"{key[:4]}...{key[-4:]}" if len(key) > 8 else "****"
        item = {
            "id": r["id"],
            "name": r["name"],
            "kind": r["kind"],
            "base_url": r["base_url"],
            "api_key_masked": masked,
            "models": json.loads(r["models_json"] or "[]"),
            "enabled": bool(r["enabled"]),
        }
        if include_secret:
            item["api_key"] = key
        out.append(item)
    return out


async def create_external_provider(name: str, base_url: str, api_key: str, models: list[str]) -> dict[str, Any]:
    pid = f"prov_{uuid.uuid4().hex[:10]}"
    now = utc_now_iso()
    async with open_db(write=True) as db:
        await db.execute(
            "INSERT INTO external_providers (id, name, kind, base_url, api_key, models_json, enabled, created_at) "
            "VALUES (?, ?, 'openai_compat', ?, ?, ?, 1, ?)",
            (pid, name, base_url.rstrip("/"), api_key, json.dumps(models, ensure_ascii=False), now),
        )
        await db.commit()
    return {
        "id": pid,
        "name": name,
        "kind": "openai_compat",
        "base_url": base_url.rstrip("/"),
        "api_key_masked": "****",
        "models": models,
        "enabled": True,
    }


async def delete_external_provider(pid: str) -> None:
    async with open_db(write=True) as db:
        await db.execute("DELETE FROM external_providers WHERE id = ?", (pid,))
        await db.commit()


# ---------------- Projects ----------------
def _row_to_project(row: aiosqlite.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "template_type": row["template_type"],
        "current_version": row["current_version"],
        "graph_json": json.loads(row["graph_json"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


async def list_projects() -> list[dict[str, Any]]:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM projects ORDER BY updated_at DESC")
        rows = await cur.fetchall()
    return [_row_to_project(r) for r in rows]


async def get_project(project_id: str) -> dict[str, Any] | None:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM projects WHERE id = ?", (project_id,))
        row = await cur.fetchone()
    return _row_to_project(row) if row else None


async def create_project(name: str, template_type: str, graph_json: dict[str, Any]) -> dict[str, Any]:
    pid = f"proj_{uuid.uuid4().hex[:10]}"
    now = utc_now_iso()
    g_str = json.dumps(graph_json, ensure_ascii=False)
    async with open_db(write=True) as db:
        await db.execute(
            "INSERT INTO projects (id, name, template_type, current_version, graph_json, created_at, updated_at) "
            "VALUES (?, ?, ?, 1, ?, ?, ?)",
            (pid, name, template_type, g_str, now, now),
        )
        await db.execute(
            "INSERT INTO canvas_snapshots (id, project_id, version, graph_json, created_at) "
            "VALUES (?, ?, 1, ?, ?)",
            (f"snap_{uuid.uuid4().hex[:10]}", pid, g_str, now),
        )
        await db.commit()
    return {
        "id": pid,
        "name": name,
        "template_type": template_type,
        "current_version": 1,
        "graph_json": graph_json,
        "created_at": now,
        "updated_at": now,
    }


async def update_project(
    project_id: str,
    name: str | None = None,
    graph_json: dict[str, Any] | None = None,
    bump_version: bool = True,
) -> dict[str, Any] | None:
    existing = await get_project(project_id)
    if not existing:
        return None
    next_name = name if name is not None else existing["name"]
    next_graph = graph_json if graph_json is not None else existing["graph_json"]
    next_ver = existing["current_version"] + (1 if bump_version and graph_json is not None else 0)
    now = utc_now_iso()
    g_str = json.dumps(next_graph, ensure_ascii=False)
    async with open_db(write=True) as db:
        await db.execute(
            "UPDATE projects SET name = ?, current_version = ?, graph_json = ?, updated_at = ? WHERE id = ?",
            (next_name, next_ver, g_str, now, project_id),
        )
        if bump_version and graph_json is not None:
            await db.execute(
                "INSERT INTO canvas_snapshots (id, project_id, version, graph_json, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (f"snap_{uuid.uuid4().hex[:10]}", project_id, next_ver, g_str, now),
            )
        await db.commit()
    return {
        "id": project_id,
        "name": next_name,
        "template_type": existing["template_type"],
        "current_version": next_ver,
        "graph_json": next_graph,
        "created_at": existing["created_at"],
        "updated_at": now,
    }


async def delete_project(project_id: str) -> None:
    async with open_db(write=True) as db:
        await db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        await db.execute("DELETE FROM canvas_snapshots WHERE project_id = ?", (project_id,))
        await db.commit()


async def sync_node_runtime_to_project(
    project_id: str,
    node_id: str,
    status: str,
    progress: int = 0,
    status_message: str | None = None,
    queue_reason: str | None = None,
    account_label: str | None = None,
    error: str | None = None,
    output: dict[str, Any] | None = None,
) -> None:
    """Persist live node execution state & generated media URLs into projects.graph_json so reloads keep previews."""
    async with open_db(write=True) as db:
        cur = await db.execute("SELECT graph_json FROM projects WHERE id = ?", (project_id,))
        row = await cur.fetchone()
        if not row:
            return
        graph = json.loads(row[0])
        changed = False
        for node in graph.get("nodes") or []:
            if node.get("id") != node_id:
                continue
            data = node.setdefault("data", {})
            data["status"] = status
            data["progress"] = progress
            if status_message is not None:
                data["statusMessage"] = _clip_str(status_message, 500)
            data["queueReason"] = _clip_str(queue_reason, 300)
            if account_label:
                data["accountLabel"] = account_label
            data["error"] = _clip_str(error, 500)
            if output:
                if output.get("preview_url"):
                    data["previewUrl"] = output["preview_url"]
                if output.get("candidates"):
                    data["candidates"] = output["candidates"]
                if output.get("selected_candidate_id"):
                    data["selectedCandidateId"] = output["selected_candidate_id"]
                if output.get("text"):
                    data["outputText"] = output["text"]
                if output.get("video_url"):
                    data["outputVideoUrl"] = output["video_url"]
                if output.get("export_video_url"):
                    data["exportVideoUrl"] = output["export_video_url"]
                if output.get("export_zip_url"):
                    data["exportZipUrl"] = output["export_zip_url"]
                if output.get("space_html"):
                    data["spaceHtml"] = output["space_html"]
                if output.get("shots"):
                    data["shots"] = output["shots"]
                if output.get("extracted_audio_url"):
                    data["extractedAudioUrl"] = output["extracted_audio_url"]
                if output.get("detected_aspect_ratio"):
                    data["detectedAspectRatio"] = output["detected_aspect_ratio"]
                if output.get("total_duration_ms"):
                    data["totalDurationMs"] = output["total_duration_ms"]
                if output.get("source_duration_ms"):
                    data["sourceDurationMs"] = output["source_duration_ms"]
                if output.get("source_video_url"):
                    data["sourceVideoUrl"] = output["source_video_url"]
                if output.get("tail_frame_url"):
                    data["tailFrameUrl"] = output["tail_frame_url"]
                if output.get("resolved_duration"):
                    data["duration"] = output["resolved_duration"]
                if output.get("resolved_prompt"):
                    data["prompt"] = output["resolved_prompt"]
                if output.get("auto_prompt_sig"):
                    data["autoPromptSignature"] = output["auto_prompt_sig"]
                if output.get("slices"):
                    data["slices"] = output["slices"]
                if output.get("full_image_url"):
                    data["fullImageUrl"] = output["full_image_url"]
            changed = True
            break
        if changed:
            await db.execute(
                "UPDATE projects SET graph_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(graph, ensure_ascii=False), utc_now_iso(), project_id),
            )
            await db.commit()


# ---------------- Runs & Node Executions ----------------
async def create_run(project_id: str, mode: str, total_nodes: int) -> dict[str, Any]:
    rid = f"run_{uuid.uuid4().hex[:10]}"
    now = utc_now_iso()
    async with open_db(write=True) as db:
        await db.execute(
            "INSERT INTO workflow_runs (id, project_id, status, mode, completed_nodes, total_nodes, started_at) "
            "VALUES (?, ?, 'running', ?, 0, ?, ?)",
            (rid, project_id, mode, total_nodes, now),
        )
        await db.commit()
    return {
        "id": rid,
        "project_id": project_id,
        "status": "running",
        "mode": mode,
        "completed_nodes": 0,
        "total_nodes": total_nodes,
        "active_node_id": None,
        "active_node_title": None,
        "active_message": None,
        "waiting_approval_node_id": None,
        "started_at": now,
        "finished_at": None,
    }


async def update_run(run_id: str, **fields: Any) -> dict[str, Any] | None:
    allowed = {
        "status",
        "completed_nodes",
        "total_nodes",
        "active_node_id",
        "active_node_title",
        "active_message",
        "waiting_approval_node_id",
        "finished_at",
    }
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return await get_run(run_id)
    cols = ", ".join(f"{k} = ?" for k in updates)
    vals = list(updates.values()) + [run_id]
    async with open_db(write=True) as db:
        await db.execute(f"UPDATE workflow_runs SET {cols} WHERE id = ?", vals)
        await db.commit()
    return await get_run(run_id)


async def get_run(run_id: str) -> dict[str, Any] | None:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM workflow_runs WHERE id = ?", (run_id,))
        row = await cur.fetchone()
    return dict(row) if row else None


async def get_active_run_for_project(project_id: str) -> dict[str, Any] | None:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT * FROM workflow_runs WHERE project_id = ? AND status IN ('running', 'paused') "
            "ORDER BY started_at DESC LIMIT 1",
            (project_id,),
        )
        row = await cur.fetchone()
    return dict(row) if row else None


async def upsert_node_execution(
    run_id: str,
    project_id: str,
    node_id: str,
    node_title: str,
    node_kind: str,
    status: str,
    account_id: str | None = None,
    account_label: str | None = None,
    status_message: str | None = None,
    queue_reason: str | None = None,
    error: str | None = None,
    progress: int = 0,
    output: dict[str, Any] | None = None,
    upstream_task_id: str | None = None,
) -> dict[str, Any]:
    eid = f"{run_id}__{node_id}"
    now = utc_now_iso()
    status_message = _clip_str(status_message, 500)
    queue_reason = _clip_str(queue_reason, 300)
    error = _clip_str(error, 500)
    started = now if status in ("running", "queued") else None
    finished = now if status in ("completed", "failed", "cancelled") else None
    out_str = json.dumps(output, ensure_ascii=False) if output is not None else None
    async with open_db(write=True) as db:
        cur = await db.execute("SELECT started_at, output_json FROM node_executions WHERE id = ?", (eid,))
        existing = await cur.fetchone()
        if existing:
            prev_started, prev_out = existing
            started = prev_started or started
            if out_str is None:
                out_str = prev_out
            await db.execute(
                """
                UPDATE node_executions SET
                    status = ?, account_id = COALESCE(?, account_id),
                    account_label = COALESCE(?, account_label),
                    status_message = ?, queue_reason = ?, error = ?,
                    progress = ?, output_json = ?,
                    upstream_task_id = COALESCE(?, upstream_task_id),
                    started_at = ?, finished_at = COALESCE(?, finished_at),
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    status,
                    account_id,
                    account_label,
                    status_message,
                    queue_reason,
                    error,
                    progress,
                    out_str,
                    upstream_task_id,
                    started,
                    finished,
                    now,
                    eid,
                ),
            )
        else:
            await db.execute(
                """
                INSERT INTO node_executions (
                    id, run_id, project_id, node_id, node_title, node_kind, status,
                    account_id, account_label, status_message, queue_reason, error,
                    progress, output_json, upstream_task_id, started_at, finished_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    eid,
                    run_id,
                    project_id,
                    node_id,
                    node_title,
                    node_kind,
                    status,
                    account_id,
                    account_label,
                    status_message,
                    queue_reason,
                    error,
                    progress,
                    out_str,
                    upstream_task_id,
                    started,
                    finished,
                    now,
                ),
            )
        await db.commit()
    return {
        "id": eid,
        "run_id": run_id,
        "project_id": project_id,
        "node_id": node_id,
        "node_title": node_title,
        "node_kind": node_kind,
        "status": status,
        "account_id": account_id,
        "account_label": account_label,
        "status_message": status_message,
        "queue_reason": queue_reason,
        "error": error,
        "progress": progress,
        "output": json.loads(out_str) if out_str else None,
        "updated_at": now,
    }


async def list_recent_tasks(limit: int = 100) -> list[dict[str, Any]]:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            """
            SELECT ne.*, p.name AS project_name
            FROM node_executions ne
            LEFT JOIN projects p ON p.id = ne.project_id
            ORDER BY ne.updated_at DESC
            LIMIT ?
            """,
            (limit,),
        )
        rows = await cur.fetchall()
    return [dict(r) for r in rows]


async def get_run_nodes(run_id: str) -> dict[str, Any]:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM node_executions WHERE run_id = ?", (run_id,))
        rows = await cur.fetchall()
    result = {}
    for r in rows:
        item = dict(r)
        if item.get("output_json"):
            item["output"] = json.loads(item["output_json"])
        result[item["node_id"]] = item
    return result


# ---------------- Assets ----------------
VALID_ASSET_CATEGORIES = {"character", "scene", "source_video", "export", "general"}


def _infer_asset_category(row: dict[str, Any]) -> str:
    explicit = (row.get("category") or "").strip().lower()
    if explicit in VALID_ASSET_CATEGORIES:
        return explicit
    kind = row.get("kind") or ""
    fname = (row.get("filename") or "").lower()
    if kind == "export":
        return "export"
    if kind == "video":
        if fname.startswith("up_"):
            return "source_video"
        return "general"
    if kind == "image":
        if fname.startswith(("headshot_", "muse_3view_", "muse_portrait_")):
            return "character"
        if fname.startswith("muse_scene_"):
            return "scene"
        return "general"
    return "general"


async def create_asset(
    kind: str,
    filename: str,
    file_path: str,
    size_bytes: int,
    project_id: str | None = None,
    source_node_id: str | None = None,
    thumbnail_path: str | None = None,
    category: str | None = None,
    label: str | None = None,
) -> dict[str, Any]:
    aid = f"asset_{uuid.uuid4().hex[:10]}"
    now = utc_now_iso()
    cat = (category or "").strip().lower()
    if cat not in VALID_ASSET_CATEGORIES:
        cat = _infer_asset_category({"kind": kind, "filename": filename})
    clean_label = (label or "").strip()[:80] or None
    async with open_db(write=True) as db:
        await db.execute(
            """
            INSERT INTO assets (id, project_id, kind, category, label, filename, file_path, thumbnail_path, source_node_id, size_bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (aid, project_id, kind, cat, clean_label, filename, file_path, thumbnail_path, source_node_id, size_bytes, now),
        )
        await db.commit()
    return _format_asset_row(
        {
            "id": aid,
            "project_id": project_id,
            "kind": kind,
            "category": cat,
            "label": clean_label,
            "filename": filename,
            "file_path": file_path,
            "thumbnail_path": thumbnail_path,
            "source_node_id": source_node_id,
            "size_bytes": size_bytes,
            "created_at": now,
        }
    )


def _format_asset_row(row: dict[str, Any]) -> dict[str, Any]:
    rel_dir = "exports" if row["kind"] == "export" else "assets"
    url = f"/media/{rel_dir}/{row['filename']}"
    return {
        "id": row["id"],
        "project_id": row["project_id"],
        "kind": row["kind"],
        "category": _infer_asset_category(row),
        "label": row.get("label") or None,
        "filename": row["filename"],
        "file_path": row["file_path"],
        "url": url,
        "thumbnail_url": f"/media/assets/{row['thumbnail_path']}" if row.get("thumbnail_path") else None,
        "source_node_id": row["source_node_id"],
        "size_bytes": row["size_bytes"],
        "created_at": row["created_at"],
    }


async def update_asset(
    asset_id: str,
    *,
    category: str | None = None,
    label: str | None = None,
) -> dict[str, Any] | None:
    existing = await get_asset(asset_id)
    if not existing:
        return None
    next_cat = existing["category"]
    if category is not None and category.strip().lower() in VALID_ASSET_CATEGORIES:
        next_cat = category.strip().lower()
    next_label = existing.get("label")
    if label is not None:
        next_label = label.strip()[:80] or None
    async with open_db(write=True) as db:
        await db.execute(
            "UPDATE assets SET category = ?, label = ? WHERE id = ?",
            (next_cat, next_label, asset_id),
        )
        await db.commit()
    return await get_asset(asset_id)


async def list_assets(project_id: str | None = None) -> list[dict[str, Any]]:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        if project_id:
            cur = await db.execute(
                "SELECT * FROM assets WHERE project_id = ? ORDER BY created_at DESC", (project_id,)
            )
        else:
            cur = await db.execute("SELECT * FROM assets ORDER BY created_at DESC LIMIT 200")
        rows = await cur.fetchall()
    return [_format_asset_row(dict(r)) for r in rows]


async def get_asset(asset_id: str) -> dict[str, Any] | None:
    async with open_db(write=False) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute("SELECT * FROM assets WHERE id = ?", (asset_id,))
        row = await cur.fetchone()
    return _format_asset_row(dict(row)) if row else None


async def delete_asset(asset_id: str) -> dict[str, Any] | None:
    existing = await get_asset(asset_id)
    if not existing:
        return None
    async with open_db(write=True) as db:
        await db.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
        await db.commit()
    return existing


async def prune_node_temp_assets(project_id: str, source_node_id: str) -> list[str]:
    """Delete previous intermediate split/keyframe/audio assets for the same node before regenerating."""
    removed_paths: list[str] = []
    async with open_db(write=True) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            """
            SELECT id, filename, file_path FROM assets
            WHERE project_id = ? AND source_node_id = ?
              AND (filename LIKE 'split_%' OR filename LIKE 'keyframe_%' OR filename LIKE 'audio_%')
            """,
            (project_id, source_node_id),
        )
        rows = await cur.fetchall()
        for r in rows:
            if r["file_path"]:
                removed_paths.append(r["file_path"])
            await db.execute("DELETE FROM assets WHERE id = ?", (r["id"],))
        await db.commit()
    return removed_paths


async def cleanup_assets(scope: str = "temp") -> list[dict[str, Any]]:
    """Batch remove temporary/mock assets ('temp') or all generated assets while preserving user uploads ('generated')."""
    if scope == "generated":
        where = "filename NOT LIKE 'up_%'"
    else:
        where = (
            "filename LIKE 'split_%' OR filename LIKE 'keyframe_%' "
            "OR filename LIKE 'audio_%' OR filename LIKE 'mock_%'"
        )
    async with open_db(write=True) as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(f"SELECT * FROM assets WHERE {where}")
        rows = [dict(r) for r in await cur.fetchall()]
        if rows:
            await db.execute(f"DELETE FROM assets WHERE {where}")
            await db.commit()
    return rows
