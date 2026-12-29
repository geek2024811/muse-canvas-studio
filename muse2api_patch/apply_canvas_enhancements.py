"""Optional idempotent enhancement patch for czg86389-hub/muse2api (v1.6.20+).

Adds:
1. Optional `account_id` on ImageRequest / VideoRequest / ChatRequest (wired into image & video tasks).
2. Per-task `stop_event` registry forwarded into `_run_generation` + `POST /v1/tasks/{task_id}/cancel`.
3. `account_label` enrichment on image & video task polling responses.
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

MARKER = "# --- MUSE_CANVAS_ENHANCEMENT_PATCH_V2 ---"

CANCEL_BLOCK = f"""
{MARKER}
_TASK_STOP_EVENTS: dict[str, threading.Event] = {{}}
_TASK_STOP_LOCK = threading.Lock()


def _register_task_stop(task_id: str) -> threading.Event:
    ev = threading.Event()
    with _TASK_STOP_LOCK:
        _TASK_STOP_EVENTS[task_id] = ev
    return ev


def _clear_task_stop(task_id: str):
    with _TASK_STOP_LOCK:
        _TASK_STOP_EVENTS.pop(task_id, None)


@app.post("/v1/tasks/{{task_id}}/cancel")
def cancel_canvas_task(task_id: str, _=Depends(auth)):
    with _TASK_STOP_LOCK:
        ev = _TASK_STOP_EVENTS.get(task_id)
    if ev:
        ev.set()
        store.update_task(task_id, status="failed", error="用户已取消任务")
        return {{"ok": True, "cancelled": True}}
    return {{"ok": True, "cancelled": False}}
"""


def patch_muse2api(repo_dir: Path) -> None:
    app_py = repo_dir / "app.py"
    if not app_py.is_file():
        raise SystemExit(f"找不到 {app_py}，请传入正确的 muse2api 仓库路径")

    backup = repo_dir / "app.py.bak"
    src = app_py.read_text(encoding="utf-8")
    if MARKER in src:
        print("已打过 MuseCanvas V2 增强补丁，跳过重复修改。")
        return
    # If older v1 marker exists and backup is present, restore from clean backup first
    if "# --- MUSE_CANVAS_ENHANCEMENT_PATCH ---" in src and backup.is_file():
        src = backup.read_text(encoding="utf-8")
        print("检测到旧版补丁，已基于 app.py.bak 升级至 V2 完整补丁。")
    elif not backup.exists():
        shutil.copy2(app_py, backup)
        print(f"已备份原始文件至 {backup}")

    replacements = [
        # 1. Request schema optional account_id
        (
            '    async_: bool = Field(False, alias="async")',
            '    async_: bool = Field(False, alias="async")\n    account_id: str | None = None',
        ),
        (
            '    reference_image: str | None = None\n\n\nclass ChatMessage',
            '    reference_image: str | None = None\n    account_id: str | None = None\n\n\nclass ChatMessage',
        ),
        (
            '    stream_options: object | None = None',
            '    stream_options: object | None = None\n    account_id: str | None = None',
        ),
        # 2. Forward stop_event through _run_generation -> _run_generation_locked
        (
            '                    on_acquired=None, on_account=None, on_queue=None, on_error=None) -> tuple[dict, str | None]:',
            '                    on_acquired=None, on_account=None, on_queue=None, on_error=None, stop_event=None) -> tuple[dict, str | None]:',
        ),
        (
            '                                      queued=queued, queue_timeout=queue_timeout)',
            '                                      queued=queued, queue_timeout=queue_timeout, stop_event=stop_event)',
        ),
        # 3. Wire account_id + stop_event into _queue_image
        (
            '            res, acc_id = _run_generation(\n'
            '                prompt, "image", req.timeout or CFG.image_timeout,\n'
            '                reference_images=reference_images,\n'
            '                on_progress=lambda p: store.update_task(tid, progress=p),\n'
            '                on_acquired=_on_acquired, on_account=timing.account,\n'
            '                on_queue=timing.queued, on_error=timing.error)',
            '            stop_ev = _register_task_stop(tid)\n'
            '            try:\n'
            '                res, acc_id = _run_generation(\n'
            '                    prompt, "image", req.timeout or CFG.image_timeout,\n'
            '                    account_id=req.account_id,\n'
            '                    reference_images=reference_images,\n'
            '                    on_progress=lambda p: store.update_task(tid, progress=p),\n'
            '                    on_acquired=_on_acquired, on_account=timing.account,\n'
            '                    on_queue=timing.queued, on_error=timing.error, stop_event=stop_ev)\n'
            '            finally:\n'
            '                _clear_task_stop(tid)',
        ),
        # 4. Wire account_id + stop_event into create_video
        (
            '            res, acc_id = _run_generation(prompt, "video", timeout, on_progress=prog_cb,\n'
            '                                          reference_images=ref_images, on_acquired=_on_acquired, on_account=timing.account,\n'
            '                on_queue=timing.queued, on_error=timing.error)',
            '            stop_ev = _register_task_stop(task["id"])\n'
            '            try:\n'
            '                res, acc_id = _run_generation(prompt, "video", timeout, account_id=req.account_id, on_progress=prog_cb,\n'
            '                                              reference_images=ref_images, on_acquired=_on_acquired, on_account=timing.account,\n'
            '                    on_queue=timing.queued, on_error=timing.error, stop_event=stop_ev)\n'
            '            finally:\n'
            '                _clear_task_stop(task["id"])',
        ),
        # 5. Enrich get_image_task with account_label
        (
            '    out = dict(task)\n    if out.get("status") == "completed":',
            '    out = dict(task)\n'
            '    if out.get("account"):\n'
            '        _acc_obj = store.get_account(out["account"])\n'
            '        if _acc_obj:\n'
            '            out["account_label"] = _acc_obj.get("label") or out["account"]\n'
            '    if out.get("status") == "completed":',
        ),
        # 6. Enrich get_video with account_label
        (
            '    out = dict(t)\n    status = out.get("status")',
            '    out = dict(t)\n'
            '    if out.get("account"):\n'
            '        _acc_obj = store.get_account(out["account"])\n'
            '        if _acc_obj:\n'
            '            out["account_label"] = _acc_obj.get("label") or out["account"]\n'
            '    status = out.get("status")',
        ),
    ]
    applied = 0
    for old, new in replacements:
        if old in src:
            src = src.replace(old, new, 1)
            applied += 1

    src = src + "\n" + CANCEL_BLOCK
    app_py.write_text(src, encoding="utf-8")
    print(f"V2 补丁应用成功（命中 {applied}/9 处核心扩展并注入 /v1/tasks/{{task_id}}/cancel）。请重启 muse2api 生效。")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("用法: python muse2api_patch/apply_canvas_enhancements.py <muse2api仓库目录>")
    patch_muse2api(Path(sys.argv[1]).resolve())
