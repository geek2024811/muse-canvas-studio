from __future__ import annotations

import asyncio
import json
import sys
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# Ensure backend package importable
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _sample_graph():
    return {
        "nodes": [
            {
                "id": "n_text",
                "type": "workflowNode",
                "position": {"x": 0, "y": 0},
                "data": {"kind": "text", "title": "人设设定", "textContent": "街头女生，黑色连帽卫衣"},
            },
            {
                "id": "n_img",
                "type": "workflowNode",
                "position": {"x": 200, "y": 0},
                "data": {
                    "kind": "image",
                    "title": "定妆参考图",
                    "prompt": "生成 2 张 9:16 定妆图",
                    "aspectRatio": "9:16",
                    "candidateCount": 2,
                },
            },
            {
                "id": "n_pick",
                "type": "workflowNode",
                "position": {"x": 400, "y": 0},
                "data": {"kind": "pick", "title": "锁定参考图"},
            },
            {
                "id": "n_v1",
                "type": "workflowNode",
                "position": {"x": 600, "y": -100},
                "data": {"kind": "video", "title": "镜头 1", "duration": 10, "aspectRatio": "9:16"},
            },
            {
                "id": "n_v2",
                "type": "workflowNode",
                "position": {"x": 600, "y": 100},
                "data": {"kind": "video", "title": "镜头 2", "duration": 10, "aspectRatio": "9:16"},
            },
            {
                "id": "n_exp",
                "type": "workflowNode",
                "position": {"x": 850, "y": 0},
                "data": {"kind": "export", "title": "成片拼接导出", "stitchMode": "concat_normalize"},
            },
        ],
        "edges": [
            {"id": "e1", "source": "n_text", "target": "n_img"},
            {"id": "e2", "source": "n_img", "target": "n_pick"},
            {"id": "e3", "source": "n_pick", "target": "n_v1"},
            {"id": "e4", "source": "n_pick", "target": "n_v2"},
            {"id": "e5", "source": "n_v1", "target": "n_exp"},
            {"id": "e6", "source": "n_v2", "target": "n_exp"},
        ],
    }


def test_full_mock_workflow_and_ffmpeg_stitch(monkeypatch, tmp_path):
    # Isolate DB and media directories inside pytest tmp_path
    from app import config as cfg
    from app.db import database as db
    from app.media import processor as proc

    assets_dir = tmp_path / "assets"
    exports_dir = tmp_path / "exports"
    assets_dir.mkdir(parents=True, exist_ok=True)
    exports_dir.mkdir(parents=True, exist_ok=True)
    db_file = tmp_path / "test.db"

    monkeypatch.setattr(cfg, "DATA_DIR", tmp_path)
    monkeypatch.setattr(cfg, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(cfg, "EXPORTS_DIR", exports_dir)
    monkeypatch.setattr(cfg, "DB_PATH", db_file)
    monkeypatch.setattr(db, "DB_PATH", db_file)
    monkeypatch.setattr(proc, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(proc, "EXPORTS_DIR", exports_dir)

    from app.main import app

    with TestClient(app) as client:
        # 1. Health & FFmpeg availability
        h = client.get("/api/health").json()
        assert h["status"] == "ok"
        assert h["ffmpeg_available"] is True

        # 2. Configure 3-account parallel mock mode
        pool = client.put("/api/pool/config", json={"mode": "mock", "mock_account_count": 3}).json()
        assert pool["mode"] == "mock"
        assert pool["mock_account_count"] == 3

        # 3. Create project & verify version bump
        proj = client.post(
            "/api/projects",
            json={"name": "测试街舞画布", "template_type": "street_dance", "graph_json": _sample_graph()},
        ).json()
        assert proj["current_version"] == 1
        upd = client.put(
            f"/api/projects/{proj['id']}",
            json={"name": "测试街舞画布 v2", "graph_json": _sample_graph(), "bump_version": True},
        ).json()
        assert upd["current_version"] == 2

        # 4. Run DAG workflow
        run = client.post(
            f"/api/projects/{proj['id']}/runs",
            json={"mode": "mock", "graph_json": _sample_graph()},
        ).json()
        run_id = run["id"]

        # Wait until pick node pauses for approval
        import time

        paused_pick = None
        for _ in range(60):
            st = client.get(f"/api/runs/{run_id}").json()
            if st["run"]["status"] == "paused" and st["run"]["waiting_approval_node_id"] == "n_pick":
                paused_pick = st["nodes"]["n_pick"]
                break
            time.sleep(0.25)

        assert paused_pick is not None, "Workflow did not pause at pick approval gate"
        cands = paused_pick["output"]["candidates"]
        assert len(cands) == 2

        # 5. Approve candidate #2 and let 2 parallel videos + FFmpeg stitch finish
        ap = client.post(
            f"/api/runs/{run_id}/nodes/n_pick/approve",
            json={"selected_candidate_id": cands[1]["id"]},
        )
        assert ap.status_code == 200

        final_state = None
        for _ in range(100):
            st = client.get(f"/api/runs/{run_id}").json()
            if st["run"]["status"] in ("completed", "failed", "cancelled"):
                final_state = st
                break
            time.sleep(0.3)

        assert final_state is not None
        assert final_state["run"]["status"] == "completed", f"Run failed: {final_state}"
        assert final_state["run"]["completed_nodes"] == 6

        exp_out = final_state["nodes"]["n_exp"]["output"]
        assert exp_out["export_video_url"].endswith(".mp4")
        assert exp_out["export_zip_url"].endswith(".zip")

        # Verify actual files were written and non-empty
        mp4_file = exports_dir / Path(exp_out["export_video_url"]).name
        zip_file = exports_dir / Path(exp_out["export_zip_url"]).name
        assert mp4_file.is_file() and mp4_file.stat().st_size > 1000
        assert zip_file.is_file() and zip_file.stat().st_size > 1000

        # Verify generated preview/video/export URLs were persisted back to projects.graph_json
        persisted = client.get(f"/api/projects/{proj['id']}").json()
        p_nodes = {n["id"]: n["data"] for n in persisted["graph_json"]["nodes"]}
        assert p_nodes["n_img"]["status"] == "completed"
        assert p_nodes["n_img"]["previewUrl"].startswith("/media/assets/")
        assert p_nodes["n_pick"]["previewUrl"].startswith("/media/assets/")
        assert p_nodes["n_v1"]["outputVideoUrl"].endswith(".mp4")
        assert p_nodes["n_exp"]["exportVideoUrl"].endswith(".mp4")
