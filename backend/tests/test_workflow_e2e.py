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


def test_viral_remake_split_and_audio_restore(monkeypatch, tmp_path):
    """End-to-end test for Route 1 & 2 viral video remake: upload MP4 -> FFmpeg split + mute + audio extract -> parallel edit -> beat-trim + BGM restore."""
    import time
    from app import config as cfg
    from app.db import database as db
    from app.media import processor as proc

    assets_dir = tmp_path / "assets"
    exports_dir = tmp_path / "exports"
    assets_dir.mkdir(parents=True, exist_ok=True)
    exports_dir.mkdir(parents=True, exist_ok=True)
    db_file = tmp_path / "test_viral.db"

    monkeypatch.setattr(cfg, "DATA_DIR", tmp_path)
    monkeypatch.setattr(cfg, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(cfg, "EXPORTS_DIR", exports_dir)
    monkeypatch.setattr(cfg, "DB_PATH", db_file)
    monkeypatch.setattr(db, "DB_PATH", db_file)
    monkeypatch.setattr(proc, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(proc, "EXPORTS_DIR", exports_dir)

    from app.main import app

    # Create a real 7-second source video with audio & a character reference PNG
    _, src_mp4, _ = asyncio.run(proc.generate_mock_video(shot_index=1, aspect_ratio="9:16", clip_seconds=7.0))
    _, char_png, _ = proc.generate_mock_image("NewHero", variant_index=2, aspect_ratio="9:16")

    with TestClient(app) as client:
        client.put("/api/pool/config", json={"mode": "mock", "mock_account_count": 3})

        # Upload source viral video & verify thumbnail extraction
        with open(src_mp4, "rb") as f:
            up_vid = client.post("/api/assets/upload", files={"file": ("viral_src.mp4", f, "video/mp4")}).json()
        assert up_vid["kind"] == "video"
        assert up_vid["thumbnail_url"] is not None

        with open(char_png, "rb") as f:
            up_img = client.post("/api/assets/upload", files={"file": ("hero.png", f, "image/png")}).json()
        assert up_img["kind"] == "image"

        viral_graph = {
            "nodes": [
                {
                    "id": "src_v",
                    "type": "workflowNode",
                    "position": {"x": 0, "y": 0},
                    "data": {
                        "kind": "asset",
                        "title": "原爆款视频",
                        "outputVideoUrl": up_vid["url"],
                        "previewUrl": up_vid["thumbnail_url"],
                    },
                },
                {
                    "id": "char_i",
                    "type": "workflowNode",
                    "position": {"x": 0, "y": 200},
                    "data": {
                        "kind": "asset",
                        "title": "新主角图",
                        "previewUrl": up_img["url"],
                    },
                },
                {
                    "id": "sp1",
                    "type": "workflowNode",
                    "position": {"x": 300, "y": 0},
                    "data": {
                        "kind": "split",
                        "title": "切段与去声",
                        "splitMode": "segment",
                        "segmentSeconds": 4,
                        "stripAudio": True,
                    },
                },
                {
                    "id": "ed1",
                    "type": "workflowNode",
                    "position": {"x": 620, "y": -80},
                    "data": {
                        "kind": "video",
                        "title": "换角段 1",
                        "videoMode": "edit",
                        "segmentIndex": 1,
                        "aspectRatio": "9:16",
                        "duration": 4,
                    },
                },
                {
                    "id": "ed2",
                    "type": "workflowNode",
                    "position": {"x": 620, "y": 120},
                    "data": {
                        "kind": "video",
                        "title": "换角段 2",
                        "videoMode": "edit",
                        "segmentIndex": 2,
                        "aspectRatio": "9:16",
                        "duration": 4,
                    },
                },
                {
                    "id": "ex1",
                    "type": "workflowNode",
                    "position": {"x": 950, "y": 20},
                    "data": {
                        "kind": "export",
                        "title": "卡拍拼接+原声回填",
                        "stitchMode": "concat_normalize",
                        "trimToSourceDuration": True,
                        "restoreOriginalAudio": True,
                        "seamBlendSec": 0.15,
                    },
                },
            ],
            "edges": [
                {"id": "ve1", "source": "src_v", "target": "sp1"},
                {"id": "ve2", "source": "sp1", "target": "ed1"},
                {"id": "ve3", "source": "sp1", "target": "ed2"},
                {"id": "ve4", "source": "char_i", "target": "ed1"},
                {"id": "ve5", "source": "char_i", "target": "ed2"},
                {"id": "ve6", "source": "ed1", "target": "ex1"},
                {"id": "ve7", "source": "ed2", "target": "ex1"},
            ],
        }

        proj = client.post(
            "/api/projects",
            json={"name": "爆款复刻双段测试", "template_type": "viral_swap", "graph_json": viral_graph},
        ).json()
        run = client.post(
            f"/api/projects/{proj['id']}/runs",
            json={"mode": "mock", "graph_json": viral_graph},
        ).json()

        final_state = None
        for _ in range(100):
            st = client.get(f"/api/runs/{run['id']}").json()
            if st["run"]["status"] in ("completed", "failed", "cancelled"):
                final_state = st
                break
            time.sleep(0.25)

        assert final_state is not None
        assert final_state["run"]["status"] == "completed", f"Viral run failed: {final_state}"
        sp_out = final_state["nodes"]["sp1"]["output"]
        assert len(sp_out["shots"]) == 2
        assert sp_out["extracted_audio_url"].endswith(".m4a")
        ex_out = final_state["nodes"]["ex1"]["output"]
        mp4_out = exports_dir / Path(ex_out["export_video_url"]).name
        assert mp4_out.is_file() and mp4_out.stat().st_size > 1000

        # Verify smart resume (reuse_completed=True): simulate ed1 failed while ed2 already completed
        saved_proj = client.get(f"/api/projects/{proj['id']}").json()
        resume_graph = saved_proj["graph_json"]
        ed2_orig_url = next(n["data"]["outputVideoUrl"] for n in resume_graph["nodes"] if n["id"] == "ed2")
        for n in resume_graph["nodes"]:
            if n["id"] == "ed1":
                n["data"]["status"] = "failed"
                n["data"].pop("outputVideoUrl", None)

        run2 = client.post(
            f"/api/projects/{proj['id']}/runs",
            json={"mode": "mock", "reuse_completed": True, "graph_json": resume_graph},
        ).json()
        final2 = None
        for _ in range(100):
            st2 = client.get(f"/api/runs/{run2['id']}").json()
            if st2["run"]["status"] in ("completed", "failed", "cancelled"):
                final2 = st2
                break
            time.sleep(0.25)

        assert final2 is not None and final2["run"]["status"] == "completed"
        # ed2 must NOT have been regenerated; its output URL in saved project must stay identical
        after_proj = client.get(f"/api/projects/{proj['id']}").json()
        ed2_after_url = next(n["data"]["outputVideoUrl"] for n in after_proj["graph_json"]["nodes"] if n["id"] == "ed2")
        ed1_after_url = next(n["data"]["outputVideoUrl"] for n in after_proj["graph_json"]["nodes"] if n["id"] == "ed1")
        assert ed2_after_url == ed2_orig_url
        assert ed1_after_url and ed1_after_url.endswith(".mp4")
        # Export must have re-stitched cleanly with the new ed1 + reused ed2
        ex2_out = final2["nodes"]["ex1"]["output"]
        assert ex2_out["export_video_url"] != ex_out["export_video_url"]
        assert (exports_dir / Path(ex2_out["export_video_url"]).name).is_file()


def test_novel_chapters_script_and_categorized_assets(tmp_path: Path, monkeypatch):
    import time
    from fastapi.testclient import TestClient

    import app.config as cfg
    import app.db.database as db_mod
    import app.media.novel_parser as novel_mod
    import app.media.processor as proc
    import app.routers.api as api_mod

    data_dir = tmp_path / "data"
    assets_dir = data_dir / "assets"
    exports_dir = data_dir / "exports"
    assets_dir.mkdir(parents=True, exist_ok=True)
    exports_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(cfg, "DATA_DIR", data_dir)
    monkeypatch.setattr(cfg, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(cfg, "EXPORTS_DIR", exports_dir)
    monkeypatch.setattr(cfg, "DB_PATH", data_dir / "test_novel.db")
    monkeypatch.setattr(db_mod, "DB_PATH", data_dir / "test_novel.db")
    monkeypatch.setattr(api_mod, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(novel_mod, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(proc, "ASSETS_DIR", assets_dir)
    monkeypatch.setattr(proc, "EXPORTS_DIR", exports_dir)

    from app.main import app

    _, char_png, _ = proc.generate_mock_image("Hero", variant_index=0, aspect_ratio="9:16")

    sample_novel = (
        "第一章 雨夜重逢\n"
        "深秋的细雨拍打着咖啡馆落地窗，林婉儿推门而入，目光落在靠窗的男子身上。\n"
        "男子放下咖啡杯抬头看她，声音低沉而克制。\n\n"
        "第二章 暗巷追逐\n"
        "霓虹灯倒映在积水的青石板路上，脚步声在窄巷深处骤然加快。\n"
        "林婉儿闪身躲入骑楼阴影中，屏住呼吸听着身后的动静。\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        client.put("/api/pool/config", json={"mode": "mock", "mock_account_count": 2})

        # 1. Novel upload & chapter parsing
        parsed = client.post(
            "/api/novels/parse",
            files={"file": ("雨夜迷踪.txt", sample_novel, "text/plain")},
        )
        assert parsed.status_code == 200, parsed.text
        pdata = parsed.json()
        assert pdata["chapter_count"] == 2
        assert "雨夜重逢" in pdata["chapters"][0]["title"]
        assert "暗巷追逐" in pdata["chapters"][1]["title"]

        ch2 = client.get(f"/api/novels/{pdata['novel_id']}/chapters/2")
        assert ch2.status_code == 200
        ch2_data = ch2.json()
        assert "青石板路" in ch2_data["content"]

        # 2. Categorized asset upload, re-tagging, 3-view & AI scene generation
        with open(char_png, "rb") as f:
            up_char = client.post(
                "/api/assets/upload",
                files={"file": ("lin.png", f, "image/png")},
                data={"category": "character", "label": "林婉儿"},
            ).json()
        assert up_char["category"] == "character"
        assert up_char["label"] == "林婉儿"

        tv = client.post(f"/api/assets/{up_char['id']}/generate-three-view", json={"aspect_ratio": "16:9"})
        assert tv.status_code == 200, tv.text
        tv_data = tv.json()
        assert tv_data["category"] == "character"
        assert "三视图" in (tv_data.get("label") or "")

        sc = client.post(
            "/api/assets/generate-scene",
            json={"prompt": "雨夜霓虹咖啡馆室内，暖黄色吊灯", "aspect_ratio": "9:16", "label": "雨夜咖啡馆"},
        )
        assert sc.status_code == 200, sc.text
        sc_data = sc.json()
        assert sc_data["category"] == "scene"
        assert sc_data["label"] == "雨夜咖啡馆"

        patched = client.patch(f"/api/assets/{up_char['id']}", json={"category": "scene", "label": "改标测试"})
        assert patched.status_code == 200
        assert patched.json()["category"] == "scene"

        # 3. Novel chapter -> structured AI storyboard script run
        graph = {
            "nodes": [
                {
                    "id": "n_txt",
                    "type": "workflowNode",
                    "position": {"x": 0, "y": 0},
                    "data": {"kind": "text", "title": "小说选章", "textContent": ch2_data["content"]},
                },
                {
                    "id": "n_scr",
                    "type": "workflowNode",
                    "position": {"x": 380, "y": 0},
                    "data": {
                        "kind": "write",
                        "title": "AI 编剧拆镜",
                        "writeMode": "script_storyboard",
                        "scriptShotCount": 3,
                        "scriptShotDuration": 6,
                        "visualStyle": "悬疑电影短剧",
                        "prompt": "突出紧张压迫感",
                    },
                },
            ],
            "edges": [{"id": "e_ts", "source": "n_txt", "target": "n_scr"}],
        }
        proj = client.post(
            "/api/projects",
            json={"name": "小说拆镜单测", "template_type": "novel_drama", "graph_json": graph},
        ).json()
        run = client.post(
            f"/api/projects/{proj['id']}/runs",
            json={"mode": "mock", "graph_json": graph},
        ).json()
        final = None
        for _ in range(60):
            st = client.get(f"/api/runs/{run['id']}").json()
            if st["run"]["status"] in ("completed", "failed", "cancelled"):
                final = st
                break
            time.sleep(0.2)
        assert final is not None and final["run"]["status"] == "completed", final
        scr_out = final["nodes"]["n_scr"]["output"]
        assert len(scr_out["script_shots"]) == 3
        assert scr_out["episode_title"]
        assert "@Image1" in scr_out["script_shots"][0]["visual_prompt"]

        # 4. Panoramic Art Slicer (5-panel X strip + 3-panel Xiaohongshu seamless scroll)
        slice_graph = {
            "nodes": [
                {
                    "id": "sl_src",
                    "type": "workflowNode",
                    "position": {"x": 0, "y": 0},
                    "data": {"kind": "asset", "title": "主图", "previewUrl": up_char["url"]},
                },
                {
                    "id": "sl_x5",
                    "type": "workflowNode",
                    "position": {"x": 380, "y": 0},
                    "data": {
                        "kind": "slice",
                        "title": "X 5连屏艺术照",
                        "sliceMode": "muse_panorama",
                        "sliceLayout": "horizontal_5",
                        "panelAspect": "9:19",
                        "gutterPct": 0,
                        "hdUpscale": True,
                        "artStyle": "dark_fantasy",
                    },
                },
                {
                    "id": "sl_xhs3",
                    "type": "workflowNode",
                    "position": {"x": 380, "y": 280},
                    "data": {
                        "kind": "slice",
                        "title": "小红书无缝3连",
                        "sliceMode": "local_only",
                        "sliceLayout": "horizontal_3",
                        "panelAspect": "3:4",
                        "gutterPct": 0,
                        "hdUpscale": True,
                    },
                },
            ],
            "edges": [
                {"id": "e_s1", "source": "sl_src", "target": "sl_x5"},
                {"id": "e_s2", "source": "sl_src", "target": "sl_xhs3"},
            ],
        }
        sl_proj = client.post(
            "/api/projects",
            json={"name": "全景切图测试", "template_type": "blank", "graph_json": slice_graph},
        ).json()
        sl_run = client.post(
            f"/api/projects/{sl_proj['id']}/runs",
            json={"mode": "mock", "graph_json": slice_graph},
        ).json()
        sl_final = None
        for _ in range(60):
            st = client.get(f"/api/runs/{sl_run['id']}").json()
            if st["run"]["status"] in ("completed", "failed", "cancelled"):
                sl_final = st
                break
            time.sleep(0.2)
        assert sl_final is not None and sl_final["run"]["status"] == "completed", sl_final
        x5_out = sl_final["nodes"]["sl_x5"]["output"]
        assert len(x5_out["slices"]) == 5
        assert x5_out["slices"][0]["width"] >= 450 and x5_out["slices"][0]["height"] >= 900
        assert (exports_dir / Path(x5_out["export_zip_url"]).name).is_file()
        xhs3_out = sl_final["nodes"]["sl_xhs3"]["output"]
        assert len(xhs3_out["slices"]) == 3
        assert xhs3_out["slices"][0]["width"] >= 400 and xhs3_out["slices"][0]["height"] >= 500
