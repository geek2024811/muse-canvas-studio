from __future__ import annotations

import json
import re
from typing import Any

from ..providers.muse2api_client import Muse2ApiClient, openai_compat_chat


def pick_external_text_provider(
    pool_cfg: dict[str, Any], providers: list[dict[str, Any]], model_sel: str = "auto"
) -> dict[str, Any] | None:
    """Resolve external OpenAI-compatible LLM for novel-to-script writing (preferring Xiaomi MiMo V2.6 Pro/Flash)."""
    sel = (model_sel or "auto").strip()
    if sel == "muse-spark":
        return None
    enabled = [p for p in providers if p.get("enabled") and p.get("api_key") and p.get("models")]
    if not enabled:
        return None

    if sel.startswith("provider:"):
        parts = sel.split(":", 2)
        if len(parts) == 3:
            _, pid, mdl = parts
            prov = next((p for p in enabled if p["id"] == pid), None)
            if prov:
                return {
                    "name": prov["name"],
                    "base_url": prov["base_url"],
                    "api_key": prov["api_key"],
                    "model": mdl,
                }

    # Auto mode: prefer Xiaomi MiMo Pro / Flash or any configured fast LLM so Muse chat quota is untouched
    preferred_order = ("mimo-v2.6-pro", "mimo-v2.6-flash", "mimo-v2.6-pro-ultraspeed", "deepseek-chat", "gpt-4o")
    for target in preferred_order:
        for prov in enabled:
            for m in prov.get("models") or []:
                if m.lower() == target:
                    return {
                        "name": prov["name"],
                        "base_url": prov["base_url"],
                        "api_key": prov["api_key"],
                        "model": m,
                    }

    # Otherwise check user's vision_model preference if it points to an external provider
    vis_sel = (pool_cfg.get("vision_model") or "").strip()
    if vis_sel.startswith("provider:"):
        parts = vis_sel.split(":", 2)
        if len(parts) == 3:
            _, pid, mdl = parts
            prov = next((p for p in enabled if p["id"] == pid), None)
            if prov:
                return {
                    "name": prov["name"],
                    "base_url": prov["base_url"],
                    "api_key": prov["api_key"],
                    "model": mdl,
                }

    first = enabled[0]
    return {
        "name": first["name"],
        "base_url": first["base_url"],
        "api_key": first["api_key"],
        "model": first["models"][0],
    }


def _extract_json_block(raw: str) -> dict[str, Any] | None:
    txt = (raw or "").strip()
    if not txt:
        return None
    # Strip markdown fences
    m = re.search(r"```(?:json)?\s*(\{[\s\S]*\})\s*```", txt)
    if m:
        txt = m.group(1).strip()
    else:
        start = txt.find("{")
        end = txt.rfind("}")
        if start != -1 and end > start:
            txt = txt[start : end + 1]
    try:
        parsed = json.loads(txt)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _format_script_readable(parsed: dict[str, Any]) -> str:
    lines: list[str] = []
    ep = (parsed.get("episode_title") or "AI 分镜剧本").strip()
    style = (parsed.get("style_note") or "").strip()
    lines.append(f"《{ep}》" + (f" · {style}" if style else ""))

    chars = parsed.get("characters") or []
    if chars:
        c_desc = "、".join(
            f"{c.get('name', '主角')}（{c.get('visual', '')}）" if isinstance(c, dict) else str(c)
            for c in chars[:4]
        )
        lines.append(f"【出场人物】{c_desc}")

    scenes = parsed.get("scenes") or []
    if scenes:
        s_desc = "、".join(
            f"{s.get('name', '主场景')}（{s.get('visual', '')}）" if isinstance(s, dict) else str(s)
            for s in scenes[:3]
        )
        lines.append(f"【核心场景】{s_desc}")

    lines.append("")
    for sh in parsed.get("shots") or []:
        idx = sh.get("index", 1)
        title = sh.get("title") or f"镜头 {idx}"
        dur = sh.get("duration") or 6
        cam = sh.get("camera") or ""
        vis = sh.get("visual_prompt") or ""
        dlg = (sh.get("dialogue") or "").strip()
        head = f"镜 {idx} ({dur}s) · {title}" + (f" [{cam}]" if cam else "")
        lines.append(head)
        lines.append(f"  画面：{vis}")
        if dlg:
            lines.append(f"  台词/旁白：{dlg}")
    return "\n".join(lines).strip()


def _normalize_script_payload(
    parsed: dict[str, Any] | None,
    raw_reply: str,
    shot_count: int,
    default_dur: int,
) -> dict[str, Any]:
    if not parsed or not isinstance(parsed.get("shots"), list) or len(parsed["shots"]) == 0:
        # Graceful fallback if LLM returned plain prose instead of JSON
        fallback_shots = []
        chunks = [c.strip() for c in re.split(r"\n{2,}|(?=镜头\s*\d+|镜\s*\d+)", raw_reply or "") if c.strip()]
        for i in range(max(1, min(shot_count, len(chunks) or 3))):
            txt = chunks[i] if i < len(chunks) else f"以 @Image1 为主角、@Image2 为场景参考展开剧情第 {i + 1} 镜。"
            fallback_shots.append(
                {
                    "index": i + 1,
                    "title": f"镜头 {i + 1}",
                    "duration": default_dur,
                    "camera": "电影中景",
                    "visual_prompt": txt[:320],
                    "dialogue": "",
                }
            )
        return {
            "episode_title": "改编分镜剧本",
            "style_note": "",
            "characters": [],
            "scenes": [],
            "shots": fallback_shots,
            "formatted_text": raw_reply.strip() or _format_script_readable({"shots": fallback_shots}),
        }

    norm_shots: list[dict[str, Any]] = []
    for i, sh in enumerate(parsed["shots"][:10], start=1):
        if not isinstance(sh, dict):
            continue
        dur_raw = sh.get("duration") or default_dur
        try:
            dur = max(4, min(15, int(round(float(dur_raw)))))
        except Exception:
            dur = default_dur
        vis = str(sh.get("visual_prompt") or sh.get("prompt") or "").strip()
        if not vis:
            continue
        norm_shots.append(
            {
                "index": i,
                "title": str(sh.get("title") or f"镜头 {i}").strip()[:36],
                "duration": dur,
                "camera": str(sh.get("camera") or "电影运镜").strip()[:24],
                "visual_prompt": vis,
                "dialogue": str(sh.get("dialogue") or "").strip()[:160],
            }
        )

    chars = [
        {
            "name": str(c.get("name") or "").strip(),
            "visual": str(c.get("visual") or "").strip(),
        }
        for c in (parsed.get("characters") or [])
        if isinstance(c, dict) and c.get("name")
    ]
    scenes = [
        {
            "name": str(s.get("name") or "").strip(),
            "visual": str(s.get("visual") or "").strip(),
        }
        for s in (parsed.get("scenes") or [])
        if isinstance(s, dict) and s.get("name")
    ]

    result = {
        "episode_title": str(parsed.get("episode_title") or "AI 改编剧本").strip()[:40],
        "style_note": str(parsed.get("style_note") or "").strip()[:80],
        "characters": chars[:6],
        "scenes": scenes[:4],
        "shots": norm_shots,
    }
    result["formatted_text"] = _format_script_readable(result)
    return result


async def generate_storyboard_script(
    *,
    source_text: str,
    director_instruction: str,
    shot_count: int = 4,
    shot_duration: int = 6,
    visual_style: str = "电影质感写实短剧",
    has_character_ref: bool = True,
    has_scene_ref: bool = True,
    mode: str = "muse2api",
    model_sel: str = "auto",
    pool_cfg: dict[str, Any],
    external_providers: list[dict[str, Any]],
    muse_client: Muse2ApiClient | None,
    ref_data_urls: list[str] | None = None,
    account_id: str | None = None,
) -> dict[str, Any]:
    """Adapt a novel chapter or creative outline into a polished, structured Muse Video 2.0 storyboard script."""
    shot_count = max(2, min(8, int(shot_count or 4)))
    shot_duration = max(4, min(12, int(shot_duration or 6)))
    trimmed_src = (source_text or "").strip()
    if len(trimmed_src) > 6500:
        trimmed_src = trimmed_src[:6500] + "\n...(本章节后半段已截断)"

    ref_guide = (
        "每个镜头的 visual_prompt 请自然使用 @Image1 指代主角人物参考、使用 @Image2 指代场景环境参考（保持全集人物相貌服装与场景光影连贯一致）。"
        if (has_character_ref and has_scene_ref)
        else "每个镜头的 visual_prompt 请自然使用 @Image1 指代主角人物参考，并补全清晰的环境与光影描写。"
    )

    prompt = (
        "你是顶级短视频与 AI 漫剧/短剧分镜编剧导演，精通把小说章节改编为高张力、强画面感、适合 Muse Video 2.0 生成的分镜剧本。\n"
        f"请阅读下面的小说章节或创意梗概，将其润色并改编为恰好 {shot_count} 个连续镜头（每镜建议 {shot_duration} 秒，画面风格：{visual_style}）。\n"
        f"导演额外要求：{director_instruction or '保留核心冲突与情绪高潮，镜头节奏紧凑有反转，把心理描写转化为看得见的眼神、微表情和动作。'}\n"
        f"参考素材规则：{ref_guide}\n\n"
        "请严格只输出合法 JSON（不要输出任何额外说明或前后缀），JSON 结构如下：\n"
        "{\n"
        '  "episode_title": "本集标题（8字以内）",\n'
        '  "style_note": "整体色调、光影与氛围概括（30字以内）",\n'
        '  "characters": [{"name": "角色名", "visual": "年龄气质、发型、服装与标志特征（适合生图建档）"}],\n'
        '  "scenes": [{"name": "场景名", "visual": "地点、时间、光线与关键陈设（适合生图建档）"}],\n'
        '  "shots": [\n'
        "    {\n"
        '      "index": 1,\n'
        '      "title": "镜1简短标题",\n'
        f'      "duration": {shot_duration},\n'
        '      "camera": "景别与运镜（如特写缓推/跟拍/俯拍）",\n'
        '      "visual_prompt": "80~140字中文视频生成提示词，明确写出景别运镜、@Image1主角动作神态、@Image2场景光影细节与氛围节奏",\n'
        '      "dialogue": "该镜台词或旁白（若纯画面无对白可留空字符串）"\n'
        "    }\n"
        "  ]\n"
        "}\n\n"
        "【原著章节 / 创意素材】：\n"
        f"{trimmed_src}"
    )

    ext = pick_external_text_provider(pool_cfg, external_providers, model_sel=model_sel)
    used_engine = "mock"
    raw_reply = ""

    if ext:
        raw_reply = await openai_compat_chat(
            ext["base_url"],
            ext["api_key"],
            ext["model"],
            prompt,
            ref_data_urls=ref_data_urls,
        )
        used_engine = f"{ext['name']} · {ext['model']}"
    elif mode == "mock" or not muse_client:
        mock_shots = []
        snippet = trimmed_src[:45].replace("\n", " ") or "都市雨夜初遇"
        for i in range(1, shot_count + 1):
            mock_shots.append(
                {
                    "index": i,
                    "title": f"镜{i} · 剧情推进",
                    "duration": shot_duration,
                    "camera": ["远景缓推", "中景跟拍", "近景特写", "环绕定格"][(i - 1) % 4],
                    "visual_prompt": f"以 @Image1 为主角、@Image2 为场景参考，{visual_style}风格，围绕「{snippet}」展开第 {i} 镜情绪动作与眼神交互，光影层次分明，电影级镜头运动。",
                    "dialogue": f"第 {i} 镜演练台词示例。" if i % 2 == 1 else "",
                }
            )
        parsed_mock = {
            "episode_title": "小说改编短剧 · 第1集",
            "style_note": visual_style,
            "characters": [{"name": "主角", "visual": "正面清晰五官，电影感自然妆造"}],
            "scenes": [{"name": "核心场景", "visual": "电影级光影构图，细节丰富"}],
            "shots": mock_shots,
        }
        res = _normalize_script_payload(parsed_mock, "", shot_count, shot_duration)
        res["engine"] = "演练脚本引擎"
        return res
    else:
        raw_reply = await muse_client.chat_completion(
            prompt,
            model=model_sel if model_sel not in ("auto", "") else "muse-spark",
            ref_data_urls=ref_data_urls,
            account_id=account_id,
        )
        used_engine = f"Muse ({model_sel or 'muse-spark'})"

    parsed = _extract_json_block(raw_reply)
    res = _normalize_script_payload(parsed, raw_reply, shot_count, shot_duration)
    res["engine"] = used_engine
    return res
