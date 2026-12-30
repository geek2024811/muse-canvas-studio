from __future__ import annotations

import asyncio
import html
import json
import logging
import math
from collections import defaultdict
from pathlib import Path
from typing import Any

from ..db import database as db
from ..media.processor import (
    create_export_zip,
    extract_audio_track,
    extract_video_tail_frame,
    file_to_data_url,
    generate_mock_image,
    generate_mock_video,
    prepare_video_ref_data_url,
    probe_media_metadata,
    resolve_local_media_path,
    slice_panoramic_art,
    split_video_into_shots,
    stitch_videos_ffmpeg,
)
from ..providers.muse2api_client import Muse2ApiClient, openai_compat_chat
from .prompt_matcher import generate_auto_remake_prompt, pick_external_vision_provider
from .script_writer import generate_storyboard_script, pick_external_text_provider

app_log = logging.getLogger("muse_canvas")


def _clip_text(val: str | None, limit: int = 500) -> str | None:
    if not isinstance(val, str):
        return val
    if len(val) <= limit:
        return val
    return val[:limit] + "... (已截断)"


class MockAccountPool:
    """Simulates N Muse accounts with 1 active task per account (identical to muse2api's AccountPoolManager)."""

    def __init__(self, count: int):
        self.count = max(1, count)
        self.accounts = [f"Muse 账号 #{i + 1}" for i in range(self.count)]
        self._queue: asyncio.Queue[str] = asyncio.Queue()
        for acc in self.accounts:
            self._queue.put_nowait(acc)

    def has_free(self) -> bool:
        return not self._queue.empty()

    async def acquire(self) -> str:
        return await self._queue.get()

    def release(self, acc: str) -> None:
        self._queue.put_nowait(acc)


class RunContext:
    def __init__(
        self,
        run_id: str,
        project_id: str,
        mode: str,
        graph: dict[str, Any],
        reuse_completed: bool = False,
        target_node_id: str | None = None,
    ):
        self.run_id = run_id
        self.project_id = project_id
        self.mode = mode
        self.graph = graph
        self.reuse_completed = reuse_completed
        self.target_node_id = target_node_id
        self.cancel_event = asyncio.Event()
        self.subscribers: list[asyncio.Queue[dict[str, Any]]] = []
        self.approval_events: dict[str, asyncio.Event] = {}
        self.approval_choices: dict[str, str] = {}
        self.node_outputs: dict[str, dict[str, Any]] = {}
        self.completed_ids: set[str] = set()
        self.failed_ids: set[str] = set()
        self.fresh_media_ids: set[str] = set()
        self.auto_prompt_cache: dict[str, str] = {}
        self.auto_prompt_lock = asyncio.Lock()
        self.task: asyncio.Task[None] | None = None

    def subscribe(self) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.subscribers.append(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        if q in self.subscribers:
            self.subscribers.remove(q)

    def broadcast(self, event: dict[str, Any]) -> None:
        for q in list(self.subscribers):
            q.put_nowait(event)


class WorkflowOrchestrator:
    def __init__(self) -> None:
        self.active_runs: dict[str, RunContext] = {}

    async def start_run(
        self,
        project_id: str,
        graph_json: dict[str, Any],
        mode: str | None = None,
        target_node_id: str | None = None,
        reuse_completed: bool = False,
    ) -> dict[str, Any]:
        pool_cfg = await db.get_pool_settings()
        effective_mode = mode or pool_cfg.get("mode", "mock")

        all_nodes = [n for n in (graph_json.get("nodes") or []) if (n.get("data") or {}).get("kind") != "group"]
        all_edges = graph_json.get("edges") or []

        selected_ids = self._compute_subgraph(all_nodes, all_edges, target_node_id)
        exec_nodes = [n for n in all_nodes if n["id"] in selected_ids]
        exec_edges = [e for e in all_edges if e["source"] in selected_ids and e["target"] in selected_ids]

        run_row = await db.create_run(project_id, effective_mode, len(exec_nodes))
        ctx = RunContext(
            run_row["id"],
            project_id,
            effective_mode,
            {"nodes": exec_nodes, "edges": exec_edges},
            reuse_completed=reuse_completed,
            target_node_id=target_node_id,
        )
        self.active_runs[run_row["id"]] = ctx

        ctx.task = asyncio.create_task(self._execute_dag(ctx, pool_cfg))
        return run_row

    async def stop_run(self, run_id: str) -> bool:
        ctx = self.active_runs.get(run_id)
        if not ctx:
            return False
        ctx.cancel_event.set()
        for ev in ctx.approval_events.values():
            ev.set()
        if ctx.task and not ctx.task.done():
            ctx.task.cancel()
        run_row = await db.update_run(
            run_id,
            status="cancelled",
            active_message="用户已手动停止运行",
            finished_at=db.utc_now_iso(),
        )
        if run_row:
            ctx.broadcast({"type": "run_update", "run": run_row})
        return True

    async def approve_pick(self, run_id: str, node_id: str, selected_candidate_id: str) -> bool:
        ctx = self.active_runs.get(run_id)
        if not ctx:
            return False
        ctx.approval_choices[node_id] = selected_candidate_id
        ev = ctx.approval_events.get(node_id)
        if ev:
            ev.set()
            return True
        return False

    def _compute_subgraph(
        self, nodes: list[dict[str, Any]], edges: list[dict[str, Any]], target_node_id: str | None
    ) -> set[str]:
        all_ids = {n["id"] for n in nodes}
        if not target_node_id or target_node_id not in all_ids:
            return all_ids
        parents: dict[str, list[str]] = defaultdict(list)
        for e in edges:
            parents[e["target"]].append(e["source"])
        needed: set[str] = set()
        stack = [target_node_id]
        while stack:
            cur = stack.pop()
            if cur in needed or cur not in all_ids:
                continue
            needed.add(cur)
            for p in parents.get(cur, []):
                stack.append(p)
        return needed

    async def _emit_node(
        self,
        ctx: RunContext,
        node: dict[str, Any],
        status: str,
        progress: int = 0,
        status_message: str | None = None,
        queue_reason: str | None = None,
        account_id: str | None = None,
        account_label: str | None = None,
        error: str | None = None,
        output: dict[str, Any] | None = None,
        upstream_task_id: str | None = None,
    ) -> None:
        status_message = _clip_text(status_message, 500)
        queue_reason = _clip_text(queue_reason, 300)
        error = _clip_text(error, 500)
        data = node.get("data") or {}
        await db.upsert_node_execution(
            run_id=ctx.run_id,
            project_id=ctx.project_id,
            node_id=node["id"],
            node_title=data.get("title") or node["id"],
            node_kind=data.get("kind") or "text",
            status=status,
            account_id=account_id,
            account_label=account_label,
            status_message=status_message,
            queue_reason=queue_reason,
            error=error,
            progress=progress,
            output=output,
            upstream_task_id=upstream_task_id,
        )
        # Persist key runtime outputs back into projects.graph_json so page reloads keep generated previews
        if status in ("waiting_approval", "completed", "failed", "cancelled") or output is not None:
            try:
                await db.sync_node_runtime_to_project(
                    project_id=ctx.project_id,
                    node_id=node["id"],
                    status=status,
                    progress=progress,
                    status_message=status_message,
                    queue_reason=queue_reason,
                    account_label=account_label,
                    error=error,
                    output=output,
                )
            except Exception:
                pass
        ctx.broadcast(
            {
                "type": "node_update",
                "run_id": ctx.run_id,
                "node_id": node["id"],
                "status": status,
                "progress": progress,
                "status_message": status_message,
                "queue_reason": queue_reason,
                "account_id": account_id,
                "account_label": account_label,
                "error": error,
                "output": output,
            }
        )
        node_title = (node.get("data") or {}).get("title") or node["id"]
        if status == "failed":
            app_log.error("[节点失败] %s (%s): %s", node_title, node["id"], (error or "")[:240])
        elif status == "completed":
            app_log.info("[节点完成] %s (%s) · %s", node_title, account_label or "-", (status_message or "已完成")[:180])
        elif status == "running" and progress in (10, 15, 20, 25):
            app_log.info("[节点执行] %s (%s): %s", node_title, account_label or "-", (status_message or "")[:180])

    async def _emit_run(self, ctx: RunContext, **fields: Any) -> None:
        if "active_message" in fields:
            fields["active_message"] = _clip_text(fields["active_message"], 400)
        row = await db.update_run(ctx.run_id, **fields)
        if row:
            ctx.broadcast({"type": "run_update", "run": row})

    async def _execute_dag(self, ctx: RunContext, pool_cfg: dict[str, Any]) -> None:
        nodes = ctx.graph["nodes"]
        edges = ctx.graph["edges"]
        node_map = {n["id"]: n for n in nodes}
        parents: dict[str, list[str]] = {n["id"]: [] for n in nodes}
        children: dict[str, list[str]] = {n["id"]: [] for n in nodes}
        in_degree: dict[str, int] = {n["id"]: 0 for n in nodes}

        for e in edges:
            src, tgt = e["source"], e["target"]
            if src in node_map and tgt in node_map:
                children[src].append(tgt)
                parents[tgt].append(src)
                in_degree[tgt] += 1

        # Initialize nodes as waiting_upstream (preserve already-completed cards visually in reuse_completed mode)
        for n in nodes:
            nd = n.get("data") or {}
            keep_visual = (
                ctx.reuse_completed
                and n["id"] != ctx.target_node_id
                and nd.get("status") == "completed"
                and nd.get("kind") != "export"
            )
            if not keep_visual:
                await self._emit_node(ctx, n, "waiting_upstream", progress=0)

        mock_pool = MockAccountPool(int(pool_cfg.get("mock_account_count") or 1))
        muse_client = Muse2ApiClient(
            pool_cfg.get("muse2api_base_url", "http://127.0.0.1:18610"),
            pool_cfg.get("muse2api_api_key", ""),
        )
        # Keep image tasks under muse2api's hard admission limit of 8
        image_queue_sem = asyncio.Semaphore(6)
        # Concurrency cap for real muse2api dispatch
        real_concurrency = max(1, int(pool_cfg.get("muse2api_concurrency") or 3))
        real_video_sem = asyncio.Semaphore(real_concurrency)

        # Fetch live account map if using real muse2api
        account_labels: dict[str, str] = {}
        healthy_real_accounts = real_concurrency
        if ctx.mode == "muse2api":
            try:
                acc_res = await muse_client.list_accounts()
                accs = acc_res.get("accounts") or []
                for a in accs:
                    account_labels[a["id"]] = a.get("label") or a["id"]
                live_accs = [a for a in accs if a.get("enabled", True) and a.get("ok") is not False]
                healthy_real_accounts = max(1, len(live_accs))
                real_video_sem = asyncio.Semaphore(min(real_concurrency, healthy_real_accounts))
            except Exception:
                pass

        # Dynamic topological scheduling with full parallelism across ready nodes
        pending_tasks: set[asyncio.Task[str]] = set()
        scheduled: set[str] = set()
        shot_counter = 0

        def launch_ready() -> None:
            nonlocal shot_counter
            for nid, deg in in_degree.items():
                if deg == 0 and nid not in scheduled:
                    scheduled.add(nid)
                    node = node_map[nid]
                    cur_shot = 0
                    if (node.get("data") or {}).get("kind") == "video":
                        shot_counter += 1
                        cur_shot = shot_counter
                    t = asyncio.create_task(
                        self._run_single_node(
                            ctx=ctx,
                            node=node,
                            parent_ids=parents[nid],
                            pool_cfg=pool_cfg,
                            mock_pool=mock_pool,
                            muse_client=muse_client,
                            image_queue_sem=image_queue_sem,
                            real_video_sem=real_video_sem,
                            account_labels=account_labels,
                            healthy_real_accounts=healthy_real_accounts,
                            shot_index=cur_shot,
                        )
                    )
                    pending_tasks.add(t)

        try:
            launch_ready()
            while pending_tasks:
                if ctx.cancel_event.is_set():
                    break
                done, pending_tasks = await asyncio.wait(pending_tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    nid = task.result()
                    if nid in ctx.completed_ids:
                        for child_id in children[nid]:
                            in_degree[child_id] -= 1
                if not ctx.failed_ids and not ctx.cancel_event.is_set():
                    launch_ready()

            if ctx.cancel_event.is_set():
                await self._emit_run(
                    ctx,
                    status="cancelled",
                    completed_nodes=len(ctx.completed_ids),
                    finished_at=db.utc_now_iso(),
                )
            elif ctx.failed_ids:
                await self._emit_run(
                    ctx,
                    status="failed",
                    completed_nodes=len(ctx.completed_ids),
                    active_message="部分节点执行失败，请检查节点错误提示",
                    finished_at=db.utc_now_iso(),
                )
            else:
                await self._emit_run(
                    ctx,
                    status="completed",
                    completed_nodes=len(ctx.completed_ids),
                    active_message="全部节点已完成，成片与素材已就绪",
                    finished_at=db.utc_now_iso(),
                )
        except asyncio.CancelledError:
            for t in pending_tasks:
                t.cancel()
            await self._emit_run(
                ctx,
                status="cancelled",
                completed_nodes=len(ctx.completed_ids),
                finished_at=db.utc_now_iso(),
            )
        except Exception as exc:
            await self._emit_run(
                ctx,
                status="failed",
                active_message=str(exc)[:200],
                finished_at=db.utc_now_iso(),
            )

    def _collect_upstream(self, ctx: RunContext, parent_ids: list[str]) -> dict[str, Any]:
        texts: list[str] = []
        image_paths: list[Path] = []
        image_urls: list[str] = []
        candidates: list[dict[str, Any]] = []
        video_paths: list[Path] = []
        video_urls: list[str] = []
        video_durations_ms: list[int | None] = []
        audio_paths: list[Path] = []
        extracted_audio_paths: list[Path] = []
        tail_frame_paths: list[Path] = []
        shots: list[dict[str, Any]] = []
        video_aspect_ratios: list[str] = []
        image_aspect_ratios: list[str] = []

        node_lookup = {n["id"]: n for n in (ctx.graph.get("nodes") or [])}

        def _parent_image_priority(pid: str) -> tuple[int, float]:
            pn = node_lookup.get(pid) or {}
            pd = pn.get("data") or {}
            cat = str(pd.get("assetCategory") or "").lower()
            ttl = str(pd.get("title") or "")
            pos_y = float((pn.get("position") or {}).get("y") or 0.0)
            if cat == "character" or any(k in ttl for k in ("人物", "主角", "角色", "定妆", "三视图")):
                return (0, pos_y)
            if cat == "scene" or any(k in ttl for k in ("场景", "背景", "环境")):
                return (2, pos_y)
            return (1, pos_y)

        ordered_parents = sorted(parent_ids, key=_parent_image_priority)

        for pid in ordered_parents:
            out = ctx.node_outputs.get(pid) or {}
            if out.get("text"):
                texts.append(out["text"])
            if out.get("candidates"):
                candidates.extend(out["candidates"])
            if out.get("selected_image_path"):
                image_paths.append(Path(out["selected_image_path"]))
            elif out.get("image_path"):
                image_paths.append(Path(out["image_path"]))
            if out.get("preview_url"):
                image_urls.append(out["preview_url"])
            if out.get("video_path"):
                video_paths.append(Path(out["video_path"]))
                video_durations_ms.append(out.get("source_duration_ms"))
            if out.get("video_url"):
                video_urls.append(out["video_url"])
            if out.get("audio_path"):
                audio_paths.append(Path(out["audio_path"]))
            if out.get("extracted_audio_path"):
                extracted_audio_paths.append(Path(out["extracted_audio_path"]))
            if out.get("tail_frame_path"):
                tail_frame_paths.append(Path(out["tail_frame_path"]))
            if out.get("shots"):
                shots.extend(out["shots"])
            det_ar = out.get("detected_aspect_ratio")
            if det_ar and det_ar != "auto":
                if out.get("shots") or out.get("video_path"):
                    video_aspect_ratios.append(det_ar)
                else:
                    image_aspect_ratios.append(det_ar)

        detected_aspect = (
            video_aspect_ratios[0]
            if video_aspect_ratios
            else (image_aspect_ratios[0] if image_aspect_ratios else None)
        )

        return {
            "text": "\n\n".join(t for t in texts if t),
            "image_paths": image_paths,
            "image_urls": image_urls,
            "candidates": candidates,
            "video_paths": video_paths,
            "video_urls": video_urls,
            "video_durations_ms": video_durations_ms,
            "audio_paths": audio_paths,
            "extracted_audio_paths": extracted_audio_paths,
            "tail_frame_paths": tail_frame_paths,
            "shots": shots,
            "detected_aspect_ratio": detected_aspect,
        }

    def _try_hydrate_reusable_output(
        self,
        ctx: RunContext,
        node: dict[str, Any],
        upstream: dict[str, Any],
    ) -> dict[str, Any] | None:
        """If reuse_completed is enabled and this node already completed with intact local files, hydrate its output to skip re-running."""
        nid = node["id"]
        data = node.get("data") or {}
        kind = data.get("kind", "text")
        if not ctx.reuse_completed or nid == ctx.target_node_id:
            return None
        if data.get("status") != "completed":
            return None
        # Always run lightweight local text/asset nodes fresh so latest edits & uploads are reflected
        if kind in ("text", "asset"):
            return None

        if kind == "split":
            shots = data.get("shots") or []
            if not shots:
                return None
            # If user swapped in a different source video, do NOT reuse old split segments
            up_vid_url = upstream["video_urls"][0] if upstream["video_urls"] else None
            saved_src = data.get("sourceVideoUrl")
            if saved_src and up_vid_url and saved_src != up_vid_url:
                return None
            hydrated_shots: list[dict[str, Any]] = []
            for sh in shots:
                vp = resolve_local_media_path(sh.get("video_url"))
                if not vp:
                    return None
                kfp = resolve_local_media_path(sh.get("keyframe_url"))
                hydrated_shots.append(
                    {
                        **sh,
                        "video_path": str(vp),
                        "keyframe_path": str(kfp) if kfp else None,
                    }
                )
            ea_url = data.get("extractedAudioUrl")
            ea_path = resolve_local_media_path(ea_url) if ea_url else None
            if ea_url and not ea_path:
                return None
            return {
                "shots": hydrated_shots,
                "preview_url": data.get("previewUrl"),
                "extracted_audio_url": ea_url,
                "extracted_audio_path": str(ea_path) if ea_path else None,
                "detected_aspect_ratio": data.get("detectedAspectRatio") or "9:16",
                "total_duration_ms": data.get("totalDurationMs"),
                "video_path": hydrated_shots[0]["video_path"],
                "video_url": hydrated_shots[0]["video_url"],
                "source_duration_ms": hydrated_shots[0].get("duration_ms"),
                "source_video_url": up_vid_url,
            }

        if kind == "write":
            if data.get("outputText") or data.get("scriptShots"):
                return {
                    "text": data.get("outputText") or "",
                    "script_shots": data.get("scriptShots"),
                    "script_characters": data.get("scriptCharacters"),
                    "script_scenes": data.get("scriptScenes"),
                    "episode_title": data.get("episodeTitle"),
                    "style_note": data.get("styleNote"),
                }
            return None

        if kind == "image":
            img_p = resolve_local_media_path(data.get("previewUrl"))
            if not img_p:
                return None
            cands = data.get("candidates") or []
            cand_paths = {}
            for c in cands:
                cp = resolve_local_media_path(c.get("url"))
                if cp and c.get("id"):
                    cand_paths[c["id"]] = str(cp)
            return {
                "text": data.get("prompt") or "",
                "preview_url": data.get("previewUrl"),
                "image_path": str(img_p),
                "candidates": cands,
                "candidate_paths": cand_paths,
                "detected_aspect_ratio": data.get("detectedAspectRatio")
                or (data.get("aspectRatio") if data.get("aspectRatio") != "auto" else None),
            }

        if kind == "pick":
            img_p = resolve_local_media_path(data.get("previewUrl"))
            if not img_p:
                return None
            return {
                "text": upstream["text"],
                "preview_url": data.get("previewUrl"),
                "selected_candidate_id": data.get("selectedCandidateId"),
                "selected_image_path": str(img_p),
                "candidates": data.get("candidates") or [],
                "detected_aspect_ratio": data.get("detectedAspectRatio") or upstream.get("detected_aspect_ratio"),
            }

        if kind == "video":
            vid_p = resolve_local_media_path(data.get("outputVideoUrl"))
            if not vid_p:
                return None
            seg_idx = int(data.get("segmentIndex") or 0)
            src_dur_ms = data.get("sourceDurationMs")
            if not src_dur_ms and upstream["shots"]:
                chosen = next((s for s in upstream["shots"] if s["index"] == (seg_idx or 1)), upstream["shots"][0])
                src_dur_ms = chosen.get("duration_ms")
            det_ar = data.get("detectedAspectRatio")
            if not det_ar and data.get("aspectRatio") and data.get("aspectRatio") != "auto":
                det_ar = data.get("aspectRatio")
            tail_p = resolve_local_media_path(data.get("tailFrameUrl"))
            return {
                "video_url": data.get("outputVideoUrl"),
                "video_path": str(vid_p),
                "tail_frame_path": str(tail_p) if tail_p else None,
                "text": data.get("prompt") or "",
                "source_duration_ms": src_dur_ms,
                "detected_aspect_ratio": det_ar or upstream.get("detected_aspect_ratio"),
            }

        if kind == "space":
            if data.get("spaceHtml"):
                return {"space_html": data["spaceHtml"], "text": upstream["text"]}
            return None

        if kind == "slice":
            if data.get("slices") and data.get("previewUrl"):
                full_p = resolve_local_media_path(data.get("fullImageUrl")) or resolve_local_media_path(
                    data.get("previewUrl")
                )
                return {
                    "preview_url": data.get("previewUrl"),
                    "full_image_url": data.get("fullImageUrl"),
                    "image_path": str(full_p) if full_p else None,
                    "slices": data.get("slices"),
                    "export_zip_url": data.get("exportZipUrl"),
                }
            return None

        if kind == "export":
            # Only skip export if no upstream media nodes were freshly regenerated AND the exported file still exists
            if ctx.fresh_media_ids:
                return None
            exp_p = resolve_local_media_path(data.get("exportVideoUrl"))
            if not exp_p:
                return None
            return {
                "export_video_url": data.get("exportVideoUrl"),
                "export_zip_url": data.get("exportZipUrl"),
            }

        return None

    async def _run_single_node(
        self,
        ctx: RunContext,
        node: dict[str, Any],
        parent_ids: list[str],
        pool_cfg: dict[str, Any],
        mock_pool: MockAccountPool,
        muse_client: Muse2ApiClient,
        image_queue_sem: asyncio.Semaphore,
        real_video_sem: asyncio.Semaphore,
        account_labels: dict[str, str],
        healthy_real_accounts: int,
        shot_index: int = 1,
    ) -> str:
        nid = node["id"]
        data = node.get("data") or {}
        kind = data.get("kind", "text")
        title = data.get("title") or nid
        upstream = self._collect_upstream(ctx, parent_ids)

        # Smart resume: reuse already-completed node outputs whose local files are intact
        reused_out = self._try_hydrate_reusable_output(ctx, node, upstream)
        if reused_out is not None:
            ctx.node_outputs[nid] = reused_out
            ctx.completed_ids.add(nid)
            await self._emit_node(
                ctx,
                node,
                "completed",
                progress=100,
                account_label=data.get("accountLabel"),
                status_message=data.get("statusMessage") or "已复用上次完成结果",
            )
            await self._emit_run(
                ctx,
                completed_nodes=len(ctx.completed_ids),
                active_node_id=nid,
                active_node_title=title,
                active_message=f"已跳过并复用已完成节点：{title}",
            )
            return nid

        if kind not in ("text", "asset", "export"):
            ctx.fresh_media_ids.add(nid)

        try:
            if ctx.cancel_event.is_set():
                await self._emit_node(ctx, node, "cancelled")
                return nid

            # 1. TEXT INPUT
            if kind == "text":
                text_val = (data.get("textContent") or data.get("prompt") or "").strip()
                out = {"text": text_val}
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(ctx, node, "completed", progress=100, output=out)
                await self._emit_run(
                    ctx,
                    completed_nodes=len(ctx.completed_ids),
                    active_node_id=nid,
                    active_node_title=title,
                    active_message="文本设定已就绪",
                )
                return nid

            # 2. LOCAL REFERENCE ASSET (Image / Video / Audio)
            if kind == "asset":
                preview_url = data.get("previewUrl")
                video_url = data.get("outputVideoUrl")
                audio_url = data.get("audioUrl")
                local_img = resolve_local_media_path(preview_url)
                local_vid = resolve_local_media_path(video_url)
                local_aud = resolve_local_media_path(audio_url)
                out: dict[str, Any] = {}
                if preview_url:
                    out["preview_url"] = preview_url
                if local_img and not local_vid:
                    out["image_path"] = str(local_img)
                    out["candidates"] = [
                        {"id": f"asset_{nid}", "url": preview_url, "kind": "image", "label": title}
                    ]
                    img_meta = await asyncio.to_thread(probe_media_metadata, local_img, "image")
                    if img_meta.get("aspect_ratio"):
                        out["detected_aspect_ratio"] = img_meta["aspect_ratio"]
                if local_vid:
                    out["video_path"] = str(local_vid)
                    out["video_url"] = video_url
                    vid_meta = await asyncio.to_thread(probe_media_metadata, local_vid, "video")
                    if vid_meta.get("aspect_ratio"):
                        out["detected_aspect_ratio"] = vid_meta["aspect_ratio"]
                    if vid_meta.get("duration_ms"):
                        out["source_duration_ms"] = vid_meta["duration_ms"]
                        out["total_duration_ms"] = vid_meta["duration_ms"]
                if local_aud:
                    out["audio_path"] = str(local_aud)
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                public_out = {k: v for k, v in out.items() if not k.endswith("_path")}
                await self._emit_node(ctx, node, "completed", progress=100, output=public_out)
                await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                return nid

            # 2.5 VIDEO SPLIT / SHOT DECONSTRUCTION (Local FFmpeg, 0 API quota)
            if kind == "split":
                split_mode = data.get("splitMode") or "segment"
                seg_sec = max(4, min(28, int(data.get("segmentSeconds") or 10)))
                scene_thresh = float(data.get("sceneThreshold") or 0.25)
                strip_audio = bool(data.get("stripAudio", True))
                src_video = upstream["video_paths"][0] if upstream["video_paths"] else None

                await self._emit_node(
                    ctx,
                    node,
                    "running",
                    progress=25,
                    status_message="FFmpeg 正在本地免费拆镜切段、抽首帧并剥离原声轨...",
                )
                await self._emit_run(
                    ctx,
                    active_node_id=nid,
                    active_node_title=title,
                    active_message="正在使用本地 FFmpeg 拆解原爆款视频（0 配额消耗）...",
                )

                # In mock mode with no uploaded video yet, generate a real demo source clip so users can test immediately
                if not src_video:
                    if ctx.mode == "mock":
                        _, demo_p, _ = await generate_mock_video(
                            shot_index=1,
                            aspect_ratio=data.get("aspectRatio") or "9:16",
                            clip_seconds=6.0,
                        )
                        src_video = demo_p
                    else:
                        raise RuntimeError("请先在上游「参考图 / 素材」节点上传一个原爆款视频（MP4/MOV）")

                # Prune previous intermediate split/keyframe/audio files for this node so reruns never pile up junk
                old_temp_paths = await db.prune_node_temp_assets(ctx.project_id, nid)
                for old_p in old_temp_paths:
                    try:
                        Path(old_p).unlink(missing_ok=True)
                    except Exception:
                        pass

                split_res = await split_video_into_shots(
                    video_path=src_video,
                    mode=split_mode,
                    segment_seconds=seg_sec,
                    scene_threshold=scene_thresh,
                    strip_audio=strip_audio,
                    max_shots=8,
                )

                extracted_audio_url = None
                extracted_audio_path = None
                if split_res.get("extracted_audio"):
                    ea = split_res["extracted_audio"]
                    ea_asset = await db.create_asset("audio", ea["filename"], ea["path"], ea["size"], ctx.project_id, nid)
                    extracted_audio_url = ea_asset["url"]
                    extracted_audio_path = ea["path"]

                formatted_shots: list[dict[str, Any]] = []
                for s in split_res["shots"]:
                    clip_asset = await db.create_asset(
                        "video", s["clip_filename"], s["clip_path"], s["clip_size"], ctx.project_id, nid
                    )
                    kf_url = None
                    if s.get("keyframe_filename") and s.get("keyframe_path"):
                        kf_asset = await db.create_asset(
                            "image", s["keyframe_filename"], s["keyframe_path"], s["keyframe_size"], ctx.project_id, nid
                        )
                        kf_url = kf_asset["url"]
                    formatted_shots.append(
                        {
                            "index": s["index"],
                            "start_ms": s["start_ms"],
                            "duration_ms": s["duration_ms"],
                            "duration_sec": s["duration_sec"],
                            "video_url": clip_asset["url"],
                            "video_path": s["clip_path"],
                            "keyframe_url": kf_url,
                            "keyframe_path": s.get("keyframe_path"),
                        }
                    )

                first_kf = formatted_shots[0]["keyframe_url"] if formatted_shots else None
                out = {
                    "shots": formatted_shots,
                    "preview_url": first_kf,
                    "extracted_audio_url": extracted_audio_url,
                    "extracted_audio_path": extracted_audio_path,
                    "detected_aspect_ratio": split_res["aspect_ratio"],
                    "total_duration_ms": split_res["total_duration_ms"],
                    "video_path": formatted_shots[0]["video_path"] if formatted_shots else None,
                    "video_url": formatted_shots[0]["video_url"] if formatted_shots else None,
                    "source_duration_ms": formatted_shots[0]["duration_ms"] if formatted_shots else None,
                }
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    status_message=f"拆解完成：共 {len(formatted_shots)} 段（{split_res['total_duration_ms']/1000:.1f}s · {split_res['aspect_ratio']}）",
                    output={
                        "shots": [
                            {k: v for k, v in sh.items() if not k.endswith("_path")}
                            for sh in formatted_shots
                        ],
                        "preview_url": first_kf,
                        "extracted_audio_url": extracted_audio_url,
                        "detected_aspect_ratio": split_res["aspect_ratio"],
                        "total_duration_ms": split_res["total_duration_ms"],
                        "source_video_url": upstream["video_urls"][0] if upstream["video_urls"] else None,
                    },
                )
                await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                return nid

            # 3. AI WRITING & NOVEL-TO-STORYBOARD SCREENWRITER
            if kind == "write":
                write_mode = data.get("writeMode") or "script_storyboard"
                model_sel = data.get("model") or "auto"
                ext_provs = await db.list_external_providers(include_secret=True)
                ref_data_urls = [file_to_data_url(p) for p in upstream["image_paths"][:3]] or None

                if write_mode == "script_storyboard":
                    source_text = (upstream["text"] or data.get("prompt") or "").strip()
                    if not source_text:
                        raise RuntimeError("请先在上游「文本/小说」节点导入小说选章或输入故事梗概")
                    shot_count = max(2, min(8, int(data.get("scriptShotCount") or 4)))
                    shot_dur = max(4, min(12, int(data.get("scriptShotDuration") or 6)))
                    visual_style = str(data.get("visualStyle") or "电影质感写实短剧").strip()
                    director_inst = str(data.get("prompt") or "").strip()

                    ext_preview = pick_external_text_provider(pool_cfg, ext_provs, model_sel=model_sel)
                    eng_name = f"{ext_preview['name']} ({ext_preview['model']})" if ext_preview else "AI 编剧"
                    await self._emit_node(
                        ctx,
                        node,
                        "running",
                        progress=25,
                        status_message=f"{eng_name} 正在润色章节并拆解 {shot_count} 镜分镜剧本...",
                    )
                    await self._emit_run(
                        ctx,
                        active_node_id=nid,
                        active_node_title=title,
                        active_message=f"{eng_name} 正在改编分镜剧本...",
                    )

                    script_res = await generate_storyboard_script(
                        source_text=source_text,
                        director_instruction=director_inst,
                        shot_count=shot_count,
                        shot_duration=shot_dur,
                        visual_style=visual_style,
                        has_character_ref=True,
                        has_scene_ref=True,
                        mode=ctx.mode,
                        model_sel=model_sel,
                        pool_cfg=pool_cfg,
                        external_providers=ext_provs,
                        muse_client=muse_client,
                        ref_data_urls=ref_data_urls,
                        account_id=data.get("accountId"),
                    )
                    out = {
                        "text": script_res["formatted_text"],
                        "episode_title": script_res["episode_title"],
                        "style_note": script_res["style_note"],
                        "script_characters": script_res["characters"],
                        "script_scenes": script_res["scenes"],
                        "script_shots": script_res["shots"],
                        "engine": script_res["engine"],
                    }
                    ctx.node_outputs[nid] = out
                    ctx.completed_ids.add(nid)
                    await self._emit_node(
                        ctx,
                        node,
                        "completed",
                        progress=100,
                        account_label=script_res["engine"],
                        status_message=f"已完成润色并拆解 {len(script_res['shots'])} 个镜头（可一键展开到画布）",
                        output=out,
                    )
                    await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                    return nid

                # Free-form writing mode (auto-routes to configured external LLM such as Xiaomi MiMo when model=='auto')
                prompt = f"{upstream['text']}\n\n指令：{data.get('prompt') or '扩写创意脚本与分镜'}".strip()
                ext = pick_external_text_provider(pool_cfg, ext_provs, model_sel=model_sel)
                eng_label = f"{ext['name']} · {ext['model']}" if ext else "Muse Spark"
                await self._emit_node(
                    ctx, node, "running", progress=25, status_message=f"正在调用 {eng_label} 润色脚本..."
                )
                await self._emit_run(
                    ctx,
                    active_node_id=nid,
                    active_node_title=title,
                    active_message=f"{eng_label} 正在扩写分镜脚本...",
                )
                if ext:
                    text_out = await openai_compat_chat(
                        ext["base_url"], ext["api_key"], ext["model"], prompt, ref_data_urls=ref_data_urls
                    )
                elif ctx.mode == "mock":
                    await asyncio.sleep(1.0)
                    text_out = (
                        f"【AI 扩写分镜方案】\n"
                        f"镜头 1 (0-10s)：主角转身回眸定格，随后利落律动起舞，暖色街灯勾勒轮廓。\n"
                        f"镜头 2 (10-20s)：低角度环绕滑步与手势互动，节奏感强。\n"
                        f"镜头 3 (20-30s)：高能起跳落拍并贴近镜头酷飒收尾。\n\n"
                        f"原始依据：{prompt[:120]}"
                    )
                else:
                    text_out = await muse_client.chat_completion(
                        prompt,
                        model=model_sel if model_sel != "auto" else "muse-spark",
                        ref_data_urls=ref_data_urls,
                        account_id=data.get("accountId"),
                    )

                out = {"text": text_out, "engine": eng_label}
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    account_label=eng_label,
                    status_message="脚本扩写完成",
                    output=out,
                )
                await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                return nid

            # 4. AI IMAGE GENERATION (Multi-candidate fan-out)
            if kind == "image":
                n_cand = max(1, min(4, int(data.get("candidateCount") or 2)))
                raw_aspect = data.get("aspectRatio") or "auto"
                aspect = (
                    upstream.get("detected_aspect_ratio") or "9:16"
                    if raw_aspect == "auto"
                    else raw_aspect
                )
                resolved_img_prompt: str | None = None
                base_img_prompt = data.get("prompt") or ""
                if bool(data.get("autoPrompt", False)) and (upstream["shots"] or upstream["video_paths"]):
                    seg_idx = int(data.get("segmentIndex") or 0)
                    src_frame_p: Path | None = None
                    src_vid_p: Path | None = upstream["video_paths"][0] if upstream["video_paths"] else None
                    if upstream["shots"]:
                        t_shot = next(
                            (s for s in upstream["shots"] if s["index"] == (seg_idx or 1)),
                            upstream["shots"][0],
                        )
                        if t_shot.get("keyframe_path"):
                            src_frame_p = Path(t_shot["keyframe_path"])
                    char_img_p = upstream["image_paths"][0] if upstream["image_paths"] else None
                    swap_scope = data.get("swapScope") or "full"
                    cache_key = f"img|{swap_scope}|{src_frame_p or src_vid_p}|{char_img_p}"
                    async with ctx.auto_prompt_lock:
                        cached = ctx.auto_prompt_cache.get(cache_key)
                        if (
                            not cached
                            and data.get("autoPromptSignature") == cache_key
                            and (data.get("prompt") or "").strip()
                        ):
                            cached = str(data.get("prompt")).strip()
                            ctx.auto_prompt_cache[cache_key] = cached
                            app_log.info("[自动提示词复用] %s 素材未变，直接复用已匹配提示词（0 消耗）", title)
                        if not cached:
                            ext_provs = await db.list_external_providers(include_secret=True)
                            ext_vision = pick_external_vision_provider(pool_cfg, ext_provs)
                            eng_label = ext_vision["name"] if ext_vision else "Muse Spark"
                            await self._emit_node(
                                ctx,
                                node,
                                "running",
                                progress=8,
                                status_message=f"{eng_label} 正在看图自动匹配专属重绘提示词...",
                            )
                            matched = await generate_auto_remake_prompt(
                                node_kind="image",
                                video_mode="auto",
                                swap_scope=swap_scope,
                                source_video_path=src_vid_p,
                                source_frame_path=src_frame_p,
                                character_image_path=char_img_p,
                                strip_audio=True,
                                mode=ctx.mode,
                                muse_client=muse_client,
                                external_provider=ext_vision,
                                account_id=data.get("accountId"),
                            )
                            cached = matched["prompt"]
                            ctx.auto_prompt_cache[cache_key] = cached
                    base_img_prompt = cached
                    resolved_img_prompt = cached
                    await self._emit_node(
                        ctx,
                        node,
                        "running",
                        progress=10,
                        status_message="已锁定专属重绘提示词，准备出图...",
                        output={"resolved_prompt": resolved_img_prompt, "auto_prompt_sig": cache_key},
                    )
                full_prompt = "\n".join(p for p in [upstream["text"], base_img_prompt] if p).strip()
                await self._emit_node(
                    ctx,
                    node,
                    "running",
                    progress=12,
                    status_message=f"正在向 Muse 多账号池扇出 {n_cand} 张 {aspect} 候选图任务...",
                )
                await self._emit_run(
                    ctx,
                    active_node_id=nid,
                    active_node_title=title,
                    active_message=f"正在并行生成 {n_cand} 张 {aspect} 候选参考图...",
                )

                candidates: list[dict[str, Any]] = []
                cand_paths: dict[str, Path] = {}

                async def gen_one_image(idx: int) -> dict[str, Any]:
                    if ctx.mode == "mock":
                        if not mock_pool.has_free():
                            await self._emit_node(
                                ctx,
                                node,
                                "running",
                                progress=25,
                                status_message=f"候选图 {idx}/{n_cand} 等待空闲账号中...",
                            )
                        acc = await mock_pool.acquire()
                        try:
                            await asyncio.sleep(1.3 + 0.35 * idx)
                            fname, fpath, fsize = await asyncio.to_thread(
                                generate_mock_image, title, idx, aspect
                            )
                            asset = await db.create_asset(
                                "image", fname, str(fpath), fsize, ctx.project_id, nid
                            )
                            cand_id = f"cand_{nid}_{idx}"
                            cand_paths[cand_id] = fpath
                            return {
                                "id": cand_id,
                                "url": asset["url"],
                                "kind": "image",
                                "label": f"定妆方案 {idx}",
                                "account_label": acc,
                                "asset_id": asset["id"],
                            }
                        finally:
                            mock_pool.release(acc)
                    else:
                        async with image_queue_sem:
                            # Route 2 support: if upstream split node exists, place selected shot keyframe as @Image1 (lock framing)
                            ordered_imgs: list[Path] = []
                            seg_idx = int(data.get("segmentIndex") or 0)
                            if upstream["shots"]:
                                target_shot = next(
                                    (s for s in upstream["shots"] if s["index"] == (seg_idx or 1)),
                                    upstream["shots"][0],
                                )
                                if target_shot.get("keyframe_path"):
                                    ordered_imgs.append(Path(target_shot["keyframe_path"]))
                            for p in upstream["image_paths"]:
                                if p not in ordered_imgs:
                                    ordered_imgs.append(p)
                            ref_urls = [file_to_data_url(p) for p in ordered_imgs[:6]]

                            last_img_sig = ""

                            async def on_img_poll(tinfo: dict[str, Any]) -> None:
                                nonlocal last_img_sig
                                prog = int(tinfo.get("progress") or 20)
                                acc_i = tinfo.get("account")
                                acc_n = tinfo.get("account_label") or account_labels.get(acc_i or "", acc_i)
                                sig = f"{tinfo.get('status')}|{prog}|{acc_i}"
                                if sig == last_img_sig:
                                    return
                                last_img_sig = sig
                                await self._emit_node(
                                    ctx,
                                    node,
                                    "running",
                                    progress=max(15, min(95, prog)),
                                    account_id=acc_i,
                                    account_label=acc_n,
                                    status_message=f"候选图 {idx}/{n_cand} 生成中 ({prog}%)...",
                                    upstream_task_id=tinfo.get("id"),
                                )

                            fname, fpath, fsize, acc_id = await muse_client.generate_image_async(
                                prompt=full_prompt,
                                aspect_ratio=aspect,
                                ref_data_urls=ref_urls or None,
                                model=data.get("model") or "muse-image-2.0",
                                account_id=data.get("accountId"),
                                cancel_event=ctx.cancel_event,
                                on_poll=on_img_poll,
                            )
                            asset = await db.create_asset(
                                "image", fname, str(fpath), fsize, ctx.project_id, nid
                            )
                            cand_id = f"cand_{nid}_{idx}"
                            cand_paths[cand_id] = fpath
                            return {
                                "id": cand_id,
                                "url": asset["url"],
                                "kind": "image",
                                "label": f"候选方案 {idx}",
                                "account_label": account_labels.get(acc_id or "", acc_id or "自动账号池"),
                                "asset_id": asset["id"],
                            }

                results = await asyncio.gather(*(gen_one_image(i + 1) for i in range(n_cand)))
                candidates.extend(results)
                first_cand = candidates[0]
                first_path = cand_paths[first_cand["id"]]
                out = {
                    "text": full_prompt,
                    "preview_url": first_cand["url"],
                    "image_path": str(first_path),
                    "candidates": candidates,
                    "candidate_paths": {k: str(v) for k, v in cand_paths.items()},
                    "detected_aspect_ratio": aspect,
                }
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    status_message=f"已生成 {len(candidates)} 张 {aspect} 候选图",
                    account_label=first_cand.get("account_label"),
                    output={
                        "preview_url": first_cand["url"],
                        "candidates": candidates,
                        "detected_aspect_ratio": aspect,
                        **({"resolved_prompt": resolved_img_prompt} if resolved_img_prompt else {}),
                    },
                )
                await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                return nid

            # 5. PICK CONFIRMATION (Human-in-the-Loop Gate)
            if kind == "pick":
                cands = upstream["candidates"]
                cand_path_map: dict[str, str] = {}
                for pid in parent_ids:
                    cand_path_map.update((ctx.node_outputs.get(pid) or {}).get("candidate_paths") or {})

                if not cands:
                    # Pass through single preview if no multi-candidates
                    out = {
                        "text": upstream["text"],
                        "preview_url": upstream["image_urls"][0] if upstream["image_urls"] else None,
                        "selected_image_path": str(upstream["image_paths"][0]) if upstream["image_paths"] else None,
                        "detected_aspect_ratio": upstream.get("detected_aspect_ratio"),
                    }
                    ctx.node_outputs[nid] = out
                    ctx.completed_ids.add(nid)
                    await self._emit_node(ctx, node, "completed", progress=100, output=out)
                    await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                    return nid

                ev = asyncio.Event()
                ctx.approval_events[nid] = ev
                await self._emit_node(
                    ctx,
                    node,
                    "waiting_approval",
                    progress=50,
                    status_message=f"已收到 {len(cands)} 张候选图，等待确认锁定后放行下游",
                    output={"candidates": cands, "preview_url": cands[0]["url"]},
                )
                await self._emit_run(
                    ctx,
                    status="paused",
                    active_node_id=nid,
                    active_node_title=title,
                    active_message="请在「选图确认」节点锁定最终参考图以放行下游视频",
                    waiting_approval_node_id=nid,
                )

                await ev.wait()
                if ctx.cancel_event.is_set():
                    await self._emit_node(ctx, node, "cancelled")
                    return nid

                chosen_id = ctx.approval_choices.get(nid) or cands[0]["id"]
                chosen = next((c for c in cands if c["id"] == chosen_id), cands[0])
                chosen_path = cand_path_map.get(chosen["id"]) or (
                    str(resolve_local_media_path(chosen["url"])) if resolve_local_media_path(chosen["url"]) else None
                )
                out = {
                    "text": upstream["text"],
                    "preview_url": chosen["url"],
                    "selected_candidate_id": chosen["id"],
                    "selected_image_path": chosen_path,
                    "candidates": cands,
                    "detected_aspect_ratio": upstream.get("detected_aspect_ratio"),
                }
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    status_message=f"已锁定「{chosen.get('label') or '参考图'}」，放行下游分镜",
                    output={
                        "preview_url": chosen["url"],
                        "selected_candidate_id": chosen["id"],
                        "candidates": cands,
                    },
                )
                await self._emit_run(
                    ctx,
                    status="running",
                    completed_nodes=len(ctx.completed_ids),
                    waiting_approval_node_id=None,
                    active_node_id=nid,
                    active_node_title=title,
                    active_message="已锁定参考图，下游分镜开始派发...",
                )
                return nid

            # 6. AI VIDEO GENERATION (Route 1 @Video1+@Image1 Edit & Route 2 I2V, Multi-Account Parallel)
            if kind == "video":
                raw_aspect = data.get("aspectRatio") or "auto"
                aspect = (
                    upstream.get("detected_aspect_ratio") or "9:16"
                    if raw_aspect == "auto"
                    else raw_aspect
                )
                video_mode = data.get("videoMode") or "auto"
                strip_ref_audio = bool(data.get("stripRefAudio", False))
                seg_idx = int(data.get("segmentIndex") or 0)
                prompt = (data.get("prompt") or f"以 @Image1 为主角生成高清视频").strip()
                ref_img_path = upstream["image_paths"][0] if upstream["image_paths"] else None

                # Resolve optional reference video (@Video1): either specific segment from upstream split node or whole video asset
                ref_vid_path: Path | None = None
                ref_frame_path: Path | None = None
                source_duration_ms: int | None = data.get("sourceDurationMs")
                if upstream["shots"]:
                    chosen_shot = next(
                        (s for s in upstream["shots"] if s["index"] == (seg_idx or 1)),
                        upstream["shots"][0],
                    )
                    if chosen_shot.get("video_path"):
                        ref_vid_path = Path(chosen_shot["video_path"])
                    if chosen_shot.get("keyframe_path"):
                        ref_frame_path = Path(chosen_shot["keyframe_path"])
                    source_duration_ms = chosen_shot.get("duration_ms") or source_duration_ms
                elif upstream["video_paths"]:
                    ref_vid_path = upstream["video_paths"][0]
                    if upstream["video_durations_ms"] and upstream["video_durations_ms"][0]:
                        source_duration_ms = upstream["video_durations_ms"][0]

                # Adaptive duration: ceil to whole seconds (4..15s) so Muse never generates shorter than source clip,
                # allowing export's trimToSourceDuration to cut cleanly to exact millisecond sync with original audio.
                auto_dur = bool(data.get("autoDuration", False)) or not data.get("duration")
                if auto_dur and source_duration_ms:
                    duration = max(4, min(15, int(math.ceil(source_duration_ms / 1000.0))))
                else:
                    duration = max(4, min(30, int(data.get("duration") or 6)))

                # Auto-enable edit mode when upstream reference video is attached and mode is 'auto'
                effective_video_mode = "edit" if (ref_vid_path and video_mode == "auto") else video_mode

                # Auto-match tailored swap prompt via Muse Spark vision (~10s, cached across all sibling shots in this run)
                resolved_vid_prompt: str | None = None
                if bool(data.get("autoPrompt", False)) and (ref_vid_path or ref_img_path):
                    # Use shot 1's keyframe (or parent split id) as shared cache key so 3 sibling shots share 1 vision call & stay 100% consistent
                    shared_frame = (
                        Path(upstream["shots"][0]["keyframe_path"])
                        if upstream["shots"] and upstream["shots"][0].get("keyframe_path")
                        else ref_frame_path
                    )
                    split_strip = True
                    for pn in ctx.graph.get("nodes") or []:
                        if pn["id"] in parent_ids and (pn.get("data") or {}).get("kind") == "split":
                            split_strip = bool((pn.get("data") or {}).get("stripAudio", True))
                            break
                    swap_scope = data.get("swapScope") or "full"
                    extra_imgs = upstream["image_paths"][1:3]
                    extra_key = "|".join(str(p) for p in extra_imgs)
                    cache_key = f"vid|{effective_video_mode}|{swap_scope}|{shared_frame or ref_vid_path}|{ref_img_path}|{extra_key}|{split_strip}"
                    reused_prev_prompt = False
                    async with ctx.auto_prompt_lock:
                        cached = ctx.auto_prompt_cache.get(cache_key)
                        if (
                            not cached
                            and data.get("autoPromptSignature") == cache_key
                            and (data.get("prompt") or "").strip()
                        ):
                            cached = str(data.get("prompt")).strip()
                            ctx.auto_prompt_cache[cache_key] = cached
                            reused_prev_prompt = True
                            app_log.info("[自动提示词复用] %s 素材未变，跳过重复看图直接复用上次提示词", title)
                        if not cached:
                            ext_provs = await db.list_external_providers(include_secret=True)
                            ext_vision = pick_external_vision_provider(pool_cfg, ext_provs)
                            eng_label = ext_vision["name"] if ext_vision else "Muse Spark"
                            await self._emit_node(
                                ctx,
                                node,
                                "running",
                                progress=8,
                                status_message=f"{eng_label} 正在看图自动匹配专属换角提示词...",
                            )
                            matched = await generate_auto_remake_prompt(
                                node_kind="video",
                                video_mode=effective_video_mode,
                                swap_scope=swap_scope,
                                source_video_path=ref_vid_path,
                                source_frame_path=shared_frame,
                                character_image_path=ref_img_path,
                                extra_image_paths=extra_imgs,
                                strip_audio=split_strip and not strip_ref_audio,
                                mode=ctx.mode,
                                muse_client=muse_client,
                                external_provider=ext_vision,
                                account_id=data.get("accountId"),
                            )
                            cached = matched["prompt"]
                            ctx.auto_prompt_cache[cache_key] = cached
                    prompt = cached
                    resolved_vid_prompt = cached
                    await self._emit_node(
                        ctx,
                        node,
                        "running",
                        progress=12,
                        status_message=(
                            "素材未变，已直接复用上次专属提示词（免重复调用外部模型）..."
                            if reused_prev_prompt
                            else "已自动匹配专属提示词，准备生成视频..."
                        ),
                        output={"resolved_prompt": resolved_vid_prompt, "auto_prompt_sig": cache_key},
                    )

                if ctx.mode == "mock":
                    if not mock_pool.has_free():
                        await self._emit_node(
                            ctx,
                            node,
                            "queued",
                            progress=5,
                            queue_reason="等待空闲账号（同账号有前序任务正在生成中）",
                            status_message="等待空闲账号（同账号有前序任务正在生成中）",
                        )
                    acc_label = await mock_pool.acquire()
                    try:
                        if ctx.cancel_event.is_set():
                            await self._emit_node(ctx, node, "cancelled")
                            return nid
                        muse_reply = (
                            f"Muse: 收到参考视频 @Video1 与主角图 @Image1，按 {aspect} · {duration}s 执行人物替换编辑（edit）..."
                            if ref_vid_path
                            else f"Muse: 收到参考图，我来按 {aspect}、约 {duration} 秒一镜到底生成这段视频。"
                        )
                        await self._emit_node(
                            ctx,
                            node,
                            "running",
                            progress=20,
                            account_label=acc_label,
                            status_message=muse_reply,
                            queue_reason=None,
                        )
                        await self._emit_run(
                            ctx,
                            active_node_id=nid,
                            active_node_title=title,
                            active_message=muse_reply,
                        )
                        for p in (42, 68, 88):
                            if ctx.cancel_event.is_set():
                                await self._emit_node(ctx, node, "cancelled")
                                return nid
                            await asyncio.sleep(0.85)
                            await self._emit_node(
                                ctx,
                                node,
                                "running",
                                progress=p,
                                account_label=acc_label,
                                status_message=muse_reply,
                            )

                        fname, fpath, fsize = await generate_mock_video(
                            shot_index=seg_idx or shot_index or 1,
                            aspect_ratio=aspect,
                            ref_image_path=ref_img_path,
                            clip_seconds=2.5,
                        )
                        asset = await db.create_asset("video", fname, str(fpath), fsize, ctx.project_id, nid)
                        tail_info = await asyncio.to_thread(extract_video_tail_frame, fpath)
                        tail_path_str = str(tail_info[1]) if tail_info else None
                        tail_url = f"/media/assets/{tail_info[0]}" if tail_info else None
                        out = {
                            "video_url": asset["url"],
                            "video_path": str(fpath),
                            "tail_frame_path": tail_path_str,
                            "text": prompt,
                            "source_duration_ms": source_duration_ms,
                            "detected_aspect_ratio": aspect,
                        }
                        ctx.node_outputs[nid] = out
                        ctx.completed_ids.add(nid)
                        await self._emit_node(
                            ctx,
                            node,
                            "completed",
                            progress=100,
                            account_label=acc_label,
                            status_message=f"视频成片生成完成（{aspect} · {duration}s）",
                            output={
                                "video_url": asset["url"],
                                "source_duration_ms": source_duration_ms,
                                "detected_aspect_ratio": aspect,
                                "resolved_duration": duration,
                                **({"tail_frame_url": tail_url} if tail_url else {}),
                                **({"resolved_prompt": resolved_vid_prompt} if resolved_vid_prompt else {}),
                            },
                        )
                        await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                        return nid
                    finally:
                        mock_pool.release(acc_label)

                # Real muse2api mode
                if real_video_sem.locked():
                    reason = (
                        "等待空闲账号（同账号有前序任务正在生成中）"
                        if healthy_real_accounts <= 1
                        else f"等待空闲账号（当前 {healthy_real_accounts} 个并发槽位已满）"
                    )
                    await self._emit_node(
                        ctx, node, "queued", progress=5, queue_reason=reason, status_message=reason
                    )

                async with real_video_sem:
                    if ctx.cancel_event.is_set():
                        await self._emit_node(ctx, node, "cancelled")
                        return nid

                    ref_imgs_ordered: list[Path] = list(upstream["image_paths"][:5])
                    # Tail-frame continuity chaining: if an upstream generated video node is wired in,
                    # attach its final crisp frame as the next reference image (@Image2) for seamless shot-to-shot continuity!
                    tail_chained = False
                    if upstream.get("tail_frame_paths"):
                        prev_tail = upstream["tail_frame_paths"][-1]
                        if prev_tail.is_file() and prev_tail not in ref_imgs_ordered:
                            ref_imgs_ordered.append(prev_tail)
                            tail_chained = True
                    elif upstream["video_paths"] and not upstream["shots"]:
                        # Fallback if upstream video node was reused without cached tail_frame_path
                        for pid in parent_ids:
                            p_node = next((gn for gn in ctx.graph.get("nodes") or [] if gn["id"] == pid), None)
                            if p_node and (p_node.get("data") or {}).get("kind") == "video":
                                pv = (ctx.node_outputs.get(pid) or {}).get("video_path")
                                if pv and Path(pv).is_file():
                                    tf = await asyncio.to_thread(extract_video_tail_frame, Path(pv))
                                    if tf:
                                        ref_imgs_ordered.append(tf[1])
                                        tail_chained = True
                                        break
                    ref_data_urls = [file_to_data_url(p) for p in ref_imgs_ordered[:6]]
                    effective_prompt = prompt
                    if tail_chained and len(ref_imgs_ordered) >= 2:
                        tail_idx = len(ref_imgs_ordered)
                        effective_prompt = (
                            f"{prompt} 请在首帧自然延续 @Image{tail_idx}（上一段视频的结尾画面）中的人物肤色、光影色调与镜头衔接，避免切段跳变。"
                        )
                    elif tail_chained and len(ref_imgs_ordered) == 1 and not ref_vid_path:
                        effective_prompt = (
                            f"以 @Image1（上一段视频的结尾尾帧）作为起始首帧无缝衔接继续动作：{prompt}"
                        )
                    ref_video_data_urls: list[str] | None = None
                    if ref_vid_path and ref_vid_path.is_file():
                        ref_video_data_urls = [
                            await prepare_video_ref_data_url(ref_vid_path, strip_audio=strip_ref_audio)
                        ]
                    ref_audio_data_urls = (
                        [file_to_data_url(p) for p in upstream["audio_paths"][:2]]
                        if upstream["audio_paths"]
                        else None
                    )

                    await self._emit_node(
                        ctx,
                        node,
                        "running",
                        progress=15,
                        status_message=(
                            f"Muse: 已提交 @Video1 参考视频编辑任务（{aspect} / {duration}s / {effective_video_mode}）..."
                            if ref_video_data_urls
                            else f"Muse: 已提交 {aspect} / {duration}s 视频任务至多账号池..."
                        ),
                    )
                    await self._emit_run(
                        ctx,
                        active_node_id=nid,
                        active_node_title=title,
                        active_message=f"正在调用 muse2api 生成 {title}...",
                    )

                    last_vid_sig = ""
                    last_log_ts = 0.0
                    poll_start_ts = asyncio.get_running_loop().time()

                    async def on_video_poll(tinfo: dict[str, Any]) -> None:
                        nonlocal last_vid_sig, last_log_ts
                        st = tinfo.get("status")
                        acc_id = tinfo.get("account")
                        acc_name = tinfo.get("account_label") or account_labels.get(acc_id or "", acc_id)
                        msg = tinfo.get("status_message")
                        q_reason = tinfo.get("queue_reason")
                        prog = int(tinfo.get("progress") or 15)
                        attempt = int(tinfo.get("attempt") or 1)
                        now_mono = asyncio.get_running_loop().time()
                        elapsed = int(now_mono - poll_start_ts)
                        sig = f"{st}|{prog}|{acc_id}|{attempt}|{msg}|{q_reason}"
                        if sig != last_vid_sig or (now_mono - last_log_ts) >= 30.0:
                            last_log_ts = now_mono
                            app_log.info(
                                "[Muse视频] %s | 账号:%s | 状态:%s %d%% | 第%d次尝试 | 已耗时 %ds%s",
                                title,
                                acc_name or "分配中",
                                st or "processing",
                                prog,
                                attempt,
                                elapsed,
                                f" | {q_reason or msg}" if (q_reason or msg) else "",
                            )
                        if sig == last_vid_sig:
                            return
                        last_vid_sig = sig
                        if st == "queued":
                            await self._emit_node(
                                ctx,
                                node,
                                "queued",
                                progress=prog,
                                account_id=acc_id,
                                account_label=acc_name,
                                queue_reason=q_reason or "等待空闲账号（同账号有前序任务正在生成中）",
                                status_message=msg or "等待空闲账号...",
                                upstream_task_id=tinfo.get("id"),
                            )
                        elif st in ("processing", "running"):
                            bubble = msg or f"Muse: 收到参考素材，正在生成 {aspect} · {duration}s 视频片段..."
                            await self._emit_node(
                                ctx,
                                node,
                                "running",
                                progress=prog,
                                account_id=acc_id,
                                account_label=acc_name,
                                status_message=bubble,
                                upstream_task_id=tinfo.get("id"),
                            )
                            await self._emit_run(
                                ctx,
                                active_node_id=nid,
                                active_node_title=title,
                                active_message=bubble,
                            )

                    fname, fpath, fsize, acc_id = await muse_client.generate_video_async(
                        prompt=effective_prompt,
                        duration=duration,
                        aspect_ratio=aspect,
                        video_mode=effective_video_mode,
                        ref_data_urls=ref_data_urls or None,
                        ref_video_data_urls=ref_video_data_urls,
                        ref_audio_data_urls=ref_audio_data_urls,
                        model=data.get("model") or "muse-video-2.0",
                        account_id=data.get("accountId"),
                        cancel_event=ctx.cancel_event,
                        on_poll=on_video_poll,
                    )
                    asset = await db.create_asset("video", fname, str(fpath), fsize, ctx.project_id, nid)
                    tail_info = await asyncio.to_thread(extract_video_tail_frame, fpath)
                    tail_path_str = str(tail_info[1]) if tail_info else None
                    tail_url = f"/media/assets/{tail_info[0]}" if tail_info else None
                    acc_name = account_labels.get(acc_id or "", acc_id or "Muse 账号池")
                    out = {
                        "video_url": asset["url"],
                        "video_path": str(fpath),
                        "tail_frame_path": tail_path_str,
                        "text": prompt,
                        "source_duration_ms": source_duration_ms,
                        "detected_aspect_ratio": aspect,
                    }
                    ctx.node_outputs[nid] = out
                    ctx.completed_ids.add(nid)
                    await self._emit_node(
                        ctx,
                        node,
                        "completed",
                        progress=100,
                        account_id=acc_id,
                        account_label=acc_name,
                        status_message=f"视频成片已拉取到本地（{aspect} · {duration}s）",
                        output={
                            "video_url": asset["url"],
                            "source_duration_ms": source_duration_ms,
                            "detected_aspect_ratio": aspect,
                            "resolved_duration": duration,
                            **({"tail_frame_url": tail_url} if tail_url else {}),
                            **({"resolved_prompt": resolved_vid_prompt} if resolved_vid_prompt else {}),
                        },
                    )
                    await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                    return nid

            # 7. MUSE SPACE (Phase 1 Local HTML Sandbox Preview)
            if kind == "space":
                await self._emit_node(
                    ctx, node, "running", progress=40, status_message="正在构建静态沙箱交互预览..."
                )
                img_tag = ""
                if upstream["image_urls"]:
                    img_tag = f'<img src="{html.escape(upstream["image_urls"][0])}" style="width:100%;max-height:260px;object-fit:cover;border-radius:14px;margin-bottom:12px;" />'
                body_text = html.escape(upstream["text"] or data.get("prompt") or "暂无上游文稿").replace("\n", "<br/>")
                space_html = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
body{{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f8fafc;color:#1e293b;margin:0;padding:18px;}}
.card{{background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:16px;box-shadow:0 8px 24px rgba(15,23,42,.06);}}
.badge{{display:inline-block;background:#f3e8ff;color:#7e22ce;font-size:11px;font-weight:700;padding:3px 10px;border-radius:99px;margin-bottom:10px;}}
</style></head><body><div class="card">
<div class="badge">Muse Space 静态沙箱预览</div>
<h3 style="margin:0 0 10px;font-size:15px;">{html.escape(title)}</h3>
{img_tag}
<div style="font-size:12.5px;line-height:1.7;color:#475569;">{body_text}</div>
</div></body></html>"""
                out = {"space_html": space_html, "text": upstream["text"]}
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    status_message="静态沙箱页面已生成",
                    output={"space_html": space_html},
                )
                await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                return nid

            # 7.5 PANORAMIC ART SLICER (Mode A: Lossless Local 3/5-Split | Mode B: Muse Image 2.0 21:9 Panorama -> Split)
            if kind == "slice":
                slice_mode = data.get("sliceMode") or "local_only"
                slice_layout = data.get("sliceLayout") or "horizontal_5"
                panel_aspect = data.get("panelAspect") or "auto"
                gutter_pct = float(data.get("gutterPct") or 0.0)
                hd_upscale = bool(data.get("hdUpscale", True))
                art_style = data.get("artStyle") or "dark_fantasy"
                user_prompt = (data.get("prompt") or upstream["text"] or "").strip()

                src_img_path: Path | None = upstream["image_paths"][0] if upstream["image_paths"] else None
                full_img_url: str | None = upstream["image_urls"][0] if upstream["image_urls"] else None
                used_acc_label: str | None = None

                if slice_mode == "muse_panorama":
                    style_prompts = {
                        "dark_fantasy": (
                            "暗黑奇幻史诗插画风格：深红酒红向暗夜星空的华丽色彩过渡，极高密度细节，"
                            "缀满精致黄金饰品、祖母绿宝石、珍珠垂坠、繁复纹理与奇幻异兽/长角元素，细腻厚涂光影与微光星尘"
                        ),
                        "outpaint_keep": (
                            "严格保留 @Image1 原主体人物/画面的五官、服装、姿态与色彩风格完全一致，向左右两侧无缝自然全景延展"
                            "出高密度、层次丰富的连贯场景细节与电影级氛围光影"
                        ),
                        "cinema_film": (
                            "顶级 35mm 电影宽银幕胶片艺术大片：丰富环境纵深、丁达尔戏剧光影、细腻胶片颗粒与叙事感道具陈设"
                        ),
                        "guofeng_scroll": (
                            "极致繁复的国风工笔重彩艺术长卷：金线描边、层峦云雾、琼楼玉宇与华丽服饰飘带从左至右连绵舒展"
                        ),
                        "cyber_mural": (
                            "高密度赛博霓虹概念艺术全景壁画：冷蓝与炽橙霓虹光效、精密机械结构与未来都市立体层次"
                        ),
                        "custom": "",
                    }
                    style_desc = style_prompts.get(art_style, "")
                    panorama_ar = "1:1" if slice_layout == "grid_3x3" else "21:9"
                    ref_part = (
                        "基于 @Image1 作为核心视觉主角/主元素，"
                        if src_img_path
                        else "全新高细节高清艺术创作，"
                    )
                    compose_rule = (
                        "构图铁律：画面必须从最左侧边缘一直到最右侧边缘全程铺满连贯、高密度、繁复精美的视觉主体与环境细节，"
                        "绝不在左右两端留出大块纯色空白，确保切割成 3 张或 5 张连续竖图后每一张单独看都极度精致耐看；"
                        "严禁出现任何文字、水印、分割线或画框边框。"
                    )
                    full_prompt = " ".join(
                        p for p in [ref_part, style_desc, user_prompt, compose_rule] if p
                    ).strip()

                    await self._emit_node(
                        ctx,
                        node,
                        "running",
                        progress=18,
                        status_message=f"正在调用 Muse Image 2.0 生成 {panorama_ar} 超宽高清全景艺术原图...",
                    )
                    await self._emit_run(
                        ctx,
                        active_node_id=nid,
                        active_node_title=title,
                        active_message=f"正在用 Muse 生成 {panorama_ar} 超宽全景艺术原图...",
                    )

                    if ctx.mode == "mock":
                        await asyncio.sleep(0.9)
                        fname, fpath, fsize = await asyncio.to_thread(
                            generate_mock_image,
                            full_prompt[:80] or "21:9 全景艺术大片",
                            0,
                            panorama_ar,
                        )
                        used_acc_label = "演练全景引擎"
                    else:
                        async with image_queue_sem:
                            ref_urls = (
                                [file_to_data_url(p, max_bytes=2_500_000) for p in upstream["image_paths"][:3]]
                                if upstream["image_paths"]
                                else None
                            )
                            fname, fpath, fsize, acc_id = await muse_client.generate_image_async(
                                prompt=full_prompt,
                                aspect_ratio=panorama_ar,
                                ref_data_urls=ref_urls,
                                model="muse-image-2.0",
                                account_id=data.get("accountId"),
                                cancel_event=ctx.cancel_event,
                            )
                            used_acc_label = account_labels.get(acc_id or "", acc_id)

                    full_asset = await db.create_asset(
                        "image",
                        fname,
                        str(fpath),
                        fsize,
                        ctx.project_id,
                        nid,
                        category="general",
                        label=f"{title[:16]} · Full全景原图",
                    )
                    src_img_path = fpath
                    full_img_url = full_asset["url"]
                else:
                    if not src_img_path or not src_img_path.is_file():
                        raise RuntimeError("请先在上游连接一张图片素材（或切换为「Muse 21:9 全景艺术生图再切」模式）")

                await self._emit_node(
                    ctx,
                    node,
                    "running",
                    progress=72,
                    account_label=used_acc_label,
                    status_message="正在本地高清切分连屏图组并打包 ZIP...",
                )
                sliced = await asyncio.to_thread(
                    slice_panoramic_art,
                    src_img_path,
                    slice_layout,
                    panel_aspect,
                    gutter_pct,
                    hd_upscale,
                )

                saved_slices: list[dict[str, Any]] = []
                for sl in sliced["slices"]:
                    a_row = await db.create_asset(
                        "image",
                        sl["filename"],
                        sl["file_path"],
                        sl["size_bytes"],
                        ctx.project_id,
                        nid,
                        category="general",
                        label=f"{title[:14]} · 切片{sl['index']:02d}",
                    )
                    saved_slices.append(
                        {
                            "index": sl["index"],
                            "url": a_row["url"],
                            "filename": sl["filename"],
                            "width": sl["width"],
                            "height": sl["height"],
                            "asset_id": a_row["id"],
                        }
                    )

                await db.create_asset(
                    "export",
                    sliced["zip_filename"],
                    sliced["zip_path"],
                    sliced["zip_size"],
                    ctx.project_id,
                    nid,
                    category="export",
                    label=f"{title[:14]} · {sliced['count']}连屏图包",
                )

                out = {
                    "preview_url": sliced["preview_url"],
                    "full_image_url": full_img_url,
                    "image_path": str(src_img_path),
                    "slices": saved_slices,
                    "export_zip_url": sliced["zip_url"],
                }
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    account_label=used_acc_label or "本地无损切图",
                    status_message=f"已切出 {sliced['count']} 张高清连屏艺术照（单张 {saved_slices[0]['width']}×{saved_slices[0]['height']}）+ 完整 Full 原图包",
                    output=out,
                )
                await self._emit_run(ctx, completed_nodes=len(ctx.completed_ids))
                return nid

            # 8. EXPORT & FFMPEG STITCH
            if kind == "export":
                await self._emit_node(
                    ctx,
                    node,
                    "running",
                    progress=30,
                    status_message="正在汇总上游素材并调用 FFmpeg 拼接成片...",
                )
                await self._emit_run(
                    ctx,
                    active_node_id=nid,
                    active_node_title=title,
                    active_message="FFmpeg 正在统一画幅与音轨并自动拼接成片...",
                )

                # Gather all video clips in upstream order + all project assets produced in this run
                stitch_mode = data.get("stitchMode") or "concat_normalize"
                export_video_url: str | None = None
                zip_entries: list[tuple[str, Path]] = []
                text_entries: list[tuple[str, str]] = []

                for idx, vp in enumerate(upstream["video_paths"], start=1):
                    zip_entries.append((f"clips/shot_{idx}_{vp.name}", vp))
                for idx, ip in enumerate(upstream["image_paths"], start=1):
                    zip_entries.append((f"images/ref_{idx}_{ip.name}", ip))

                # Also collect all generated images/texts from the run for complete bundle
                for src_nid, src_out in ctx.node_outputs.items():
                    if src_out.get("text"):
                        text_entries.append((f"scripts/{src_nid}.txt", src_out["text"]))
                    if src_out.get("selected_image_path"):
                        p = Path(src_out["selected_image_path"])
                        if p.is_file() and all(ep != p for _, ep in zip_entries):
                            zip_entries.append((f"images/locked_{p.name}", p))

                if upstream["video_paths"] and stitch_mode == "concat_normalize":
                    # Infer target aspect ratio from upstream detected ratio / video nodes (auto-matching portrait vs landscape)
                    raw_exp_ar = data.get("aspectRatio") or "auto"
                    if raw_exp_ar != "auto":
                        export_ratio = raw_exp_ar
                    elif upstream.get("detected_aspect_ratio"):
                        export_ratio = upstream["detected_aspect_ratio"]
                    else:
                        export_ratio = "auto"
                        for p_node in ctx.graph.get("nodes") or []:
                            p_ar = (p_node.get("data") or {}).get("aspectRatio")
                            if p_node["id"] in parent_ids and p_ar and p_ar != "auto":
                                export_ratio = p_ar
                                break
                    # Optional beat-trimming & original viral audio/BGM restoration
                    trim_ms = (
                        upstream["video_durations_ms"]
                        if bool(data.get("trimToSourceDuration", False))
                        else None
                    )
                    restore_audio_path: Path | None = None
                    if bool(data.get("restoreOriginalAudio", False)):
                        if upstream["audio_paths"]:
                            restore_audio_path = upstream["audio_paths"][0]
                        elif upstream["extracted_audio_paths"]:
                            restore_audio_path = upstream["extracted_audio_paths"][0]
                        else:
                            # Search any split node output in this run for extracted original audio
                            for src_out in ctx.node_outputs.values():
                                if src_out.get("extracted_audio_path"):
                                    restore_audio_path = Path(src_out["extracted_audio_path"])
                                    break
                            # Or extract directly from an original uploaded video asset node
                            if not restore_audio_path:
                                for gn in ctx.graph.get("nodes") or []:
                                    if (gn.get("data") or {}).get("kind") == "asset":
                                        ao = ctx.node_outputs.get(gn["id"]) or {}
                                        if ao.get("video_path"):
                                            ea = await asyncio.to_thread(extract_audio_track, Path(ao["video_path"]))
                                            if ea:
                                                restore_audio_path = ea[1]
                                                break
                    stitched_name, stitched_path, stitched_size = await stitch_videos_ffmpeg(
                        upstream["video_paths"],
                        aspect_ratio=export_ratio,
                        trim_durations_ms=trim_ms,
                        replace_audio_path=restore_audio_path,
                        seam_blend_sec=float(data.get("seamBlendSec") or 0.0),
                    )
                    stitched_asset = await db.create_asset(
                        "export", stitched_name, str(stitched_path), stitched_size, ctx.project_id, nid
                    )
                    export_video_url = stitched_asset["url"]
                    zip_entries.insert(0, (f"final_{stitched_name}", stitched_path))

                zip_name, zip_path, zip_size = await asyncio.to_thread(
                    create_export_zip, zip_entries, text_entries
                )
                zip_asset = await db.create_asset(
                    "export", zip_name, str(zip_path), zip_size, ctx.project_id, nid
                )

                out = {
                    "export_video_url": export_video_url,
                    "export_zip_url": zip_asset["url"],
                }
                ctx.node_outputs[nid] = out
                ctx.completed_ids.add(nid)
                await self._emit_node(
                    ctx,
                    node,
                    "completed",
                    progress=100,
                    status_message="成片自动拼接与原件打包已完成",
                    output=out,
                )
                await self._emit_run(
                    ctx,
                    completed_nodes=len(ctx.completed_ids),
                    active_node_id=nid,
                    active_node_title=title,
                    active_message="成片拼接已完成，可立即播放或下载",
                )
                return nid

            # Unknown fallback
            ctx.completed_ids.add(nid)
            await self._emit_node(ctx, node, "completed", progress=100)
            return nid

        except asyncio.CancelledError:
            await self._emit_node(ctx, node, "cancelled", status_message="已停止运行")
            raise
        except Exception as exc:
            ctx.failed_ids.add(nid)
            await self._emit_node(ctx, node, "failed", error=str(exc), status_message=str(exc))
            return nid


ORCHESTRATOR = WorkflowOrchestrator()
