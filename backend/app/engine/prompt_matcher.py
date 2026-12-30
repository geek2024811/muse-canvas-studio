from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any

from ..media.processor import extract_video_thumbnail, file_to_data_url
from ..providers.muse2api_client import Muse2ApiClient, openai_compat_chat

VISION_MODEL_HINTS = ("omni", "vl", "vision", "4o", "gemini", "claude", "mimo-v2")


def pick_external_vision_provider(
    pool_cfg: dict[str, Any], providers: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """Resolve which external OpenAI-compatible vision model should handle auto-prompt (avoiding Muse chat contention)."""
    sel = (pool_cfg.get("vision_model") or "auto").strip()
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

    # Auto mode: prefer vision-capable model (e.g. Xiaomi mimo-v2.6-flash / mimo-v2.6-pro) from configured third-party providers
    for prov in enabled:
        for m in prov.get("models") or []:
            ml = m.lower()
            if any(h in ml for h in VISION_MODEL_HINTS):
                return {
                    "name": prov["name"],
                    "base_url": prov["base_url"],
                    "api_key": prov["api_key"],
                    "model": m,
                }
    first = enabled[0]
    return {
        "name": first["name"],
        "base_url": first["base_url"],
        "api_key": first["api_key"],
        "model": first["models"][0],
    }

DEFAULT_EDIT_PROMPT = (
    "@Video1 是输入视频。将 @Video1 中出镜人物完整替换为 @Image1 中的新主角"
    "（必须严格换成 @Image1 的五官脸型、发型与服装款式，严禁保留原人物的脸型和旧衣服），"
    "彻底清除手机顶部状态栏、边角图标、水印和字幕；严格保留 @Video1 的镜头角度、构图、动作节奏与背景环境。"
)

DEFAULT_FACE_ONLY_EDIT_PROMPT = (
    "@Video1 是输入视频。仅将 @Video1 中出镜人物的人脸五官、妆容与神态完整替换为 @Image1 中的新主角"
    "（必须严格还原 @Image1 的眼型、鼻型、嘴唇与脸型，严禁保留原人物的脸，同时严禁把 @Image1 里的衣服带入画面）；"
    "完整保留 @Video1 原有的上衣穿搭、身材轮廓、手部动作、镜头角度与背景环境不变；彻底清除手机顶部状态栏、水印和字幕。"
)

DEFAULT_REPAINT_PROMPT = (
    "@Image1 是原视频分镜首帧，@Image2 是新主角参考照。严格保持 @Image1 的镜头构图、景别角度、动作姿态与背景环境，"
    "将画面人物完整替换为 @Image2 中的新主角（完全采用 @Image2 的五官脸型、发型与服装，严禁保留原人物的脸和旧衣服），"
    "升级为电影感高清画质，彻底去除手机状态栏、水印与字幕。"
)

DEFAULT_FACE_ONLY_REPAINT_PROMPT = (
    "@Image1 是原视频分镜首帧，@Image2 是新主角参考照。仅将 @Image1 中人物的人脸五官、妆容与神态完整替换为 @Image2 中的新主角"
    "（严格还原 @Image2 的五官脸型，严禁把 @Image2 的衣服带入画面）；完整保留 @Image1 原有的服装穿搭、身材线条、动作姿态、构图与背景环境不变，"
    "升级为电影感高清画质，彻底去除手机状态栏、水印与字幕。"
)


def _clean_prompt_reply(raw: str) -> str:
    txt = (raw or "").strip()
    # Strip markdown code blocks if model wrapped it
    txt = re.sub(r"^```[a-zA-Z]*\s*", "", txt)
    txt = re.sub(r"\s*```$", "", txt).strip()
    # Strip leading labels like "提示词：" or quotes
    txt = re.sub(r"^(?:提示词|视频编辑提示词|重绘提示词|Prompt)\s*[:：]\s*", "", txt, flags=re.I).strip()
    txt = txt.strip('"\'“”‘’').strip()
    # Collapse multiple blank lines into single space
    txt = re.sub(r"\s*\n+\s*", " ", txt).strip()
    return txt


async def generate_auto_remake_prompt(
    *,
    node_kind: str,
    video_mode: str,
    swap_scope: str = "full",
    source_video_path: Path | None,
    source_frame_path: Path | None,
    character_image_path: Path | None,
    extra_image_paths: list[Path] | None = None,
    strip_audio: bool,
    mode: str,
    muse_client: Muse2ApiClient | None,
    external_provider: dict[str, Any] | None = None,
    account_id: str | None = None,
) -> dict[str, Any]:
    """Use configured multimodal vision (e.g. Xiaomi MiMo V2.6 / Muse Spark) to inspect the source video frame +
    character/outfit/scene reference image(s) and synthesize a tailored swap/repaint prompt automatically."""
    is_route1_edit = node_kind == "video" and (video_mode == "edit" or source_video_path is not None)
    is_route2_repaint = node_kind == "image" and (source_frame_path is not None or source_video_path is not None)
    face_only = swap_scope == "face_only"
    valid_extras = [p for p in (extra_image_paths or []) if p and p.is_file()][:2]

    if is_route1_edit:
        if valid_extras and not face_only:
            fallback = (
                "@Video1 是输入视频。将 @Video1 中出镜人物完整替换为同一位新主角："
                "五官脸型、妆容与发型严格取自 @Image1，全身身材比例与服装穿搭严格取自 @Image2"
                "（仅提取参考图中的单个人物形象融入视频，严禁出现多视图拼图、分屏或多个人影，严禁保留原人物脸型和旧衣服）；"
                "彻底清除手机顶部状态栏、水印和字幕；严格保留 @Video1 的镜头角度、构图、动作节奏与背景环境。"
            )
        else:
            fallback = DEFAULT_FACE_ONLY_EDIT_PROMPT if face_only else DEFAULT_EDIT_PROMPT
    else:
        fallback = DEFAULT_FACE_ONLY_REPAINT_PROMPT if face_only else DEFAULT_REPAINT_PROMPT
    if is_route1_edit and not strip_audio:
        fallback += " 严格保留原视频人物的说话口型与嘴唇开合动作。"

    # Ensure we have a crisp frame image from source video if only video path was provided
    tmp_thumb: Path | None = None
    frame_path = source_frame_path
    if not frame_path and source_video_path and source_video_path.is_file():
        thumb = await asyncio.to_thread(extract_video_thumbnail, source_video_path, 0.8)
        if thumb:
            frame_path = thumb[1]
            tmp_thumb = thumb[1]

    try:
        if mode == "mock" and not external_provider:
            return {
                "prompt": fallback,
                "auto_matched": False,
                "source": "template_mock",
            }
        if not external_provider and not muse_client:
            return {
                "prompt": fallback,
                "auto_matched": False,
                "source": "template_mock",
            }

        ref_urls: list[str] = []
        if frame_path and frame_path.is_file():
            ref_urls.append(file_to_data_url(frame_path, max_bytes=1_500_000))
        if character_image_path and character_image_path.is_file():
            ref_urls.append(file_to_data_url(character_image_path, max_bytes=1_500_000))
        for ep in valid_extras:
            ref_urls.append(file_to_data_url(ep, max_bytes=1_500_000))

        if not ref_urls:
            return {
                "prompt": fallback,
                "auto_matched": False,
                "source": "no_media_fallback",
            }

        if is_route1_edit:
            lip_rule = (
                "；严格保留原视频的说话口型、嘴唇开合与表情节奏"
                if not strip_audio
                else ""
            )
            if len(ref_urls) >= 3:
                meta_prompt = (
                    f"你是专业 AI 短视频换角导演。我上传了 {len(ref_urls)} 张图："
                    "第 1 张是原爆款视频画面截图（@Video1），第 2 张是参考图一（@Image1），第 3 张是参考图二（@Image2）"
                    + ("，第 4 张是参考图三（@Image3）" if len(ref_urls) >= 4 else "")
                    + "。\n"
                    "请你先观察 @Image1 和 @Image2 各自的侧重点（例如常见组合：@Image1 为人脸五官/头肩多视图特写，@Image2 为全身身材比例与服装三视图；或一张人物、一张场景），"
                    "直接输出一段 140~210 字的中文视频编辑提示词给 Muse Video 2.0 使用。\n"
                    "硬性要求：\n"
                    "1. 只输出最终提示词正文，严禁输出任何解释、开场白、标题、序号或引号。\n"
                    "2. 必须以「@Video1 是输入视频。」开头，明确把 @Image1 的真实视觉特征（如五官、发型、头饰等）与 @Image2 的真实视觉特征（如服装颜色款式、全身身材比例等）"
                    "自然融合为**同一位新主角**，完整替换 @Video1 中的原人物（严禁保留原人物的脸和旧衣服）。\n"
                    "3. 如果 @Image1 或 @Image2 是多角度三视图/四视图拼图，必须明确写上：「只提取参考图中的单个人物实体融入视频，严禁出现分屏、拼图、白底背景或多个人影」。\n"
                    f"4. 严格保留 @Video1 的镜头角度、构图、肢体动作节奏与[图1具体背景环境描述]{lip_rule}；彻底清除手机状态栏、水印和字幕。"
                )
            elif len(ref_urls) >= 2:
                if face_only:
                    meta_prompt = (
                        "你是专业 AI 短视频换脸导演。我上传了 2 张图：第 1 张是原爆款视频的画面截图（@Video1），第 2 张是目标新主角参考照（@Image1）。\n"
                        "本次任务要求【仅换脸、绝对保留原视频的服装穿搭与身材轮廓】：\n"
                        "请你仔细观察图1原视频人物所穿的服装具体颜色款式与身材/场景，以及图2新主角的五官脸型、妆容和发型（同时识别图2人物穿的衣服以便明确禁止带入），"
                        "直接输出一段 120~180 字的中文视频编辑提示词给 Muse Video 2.0 使用。\n"
                        "硬性要求：\n"
                        "1. 只输出最终提示词正文，严禁输出任何解释、开场白、标题、序号或引号。\n"
                        "2. 必须严格按下面格式填入真实视觉特征：\n"
                        "@Video1 是输入视频。仅将 @Video1 中出镜人物的人脸五官、妆容与神态完整替换为 "
                        "@Image1 中[图2新主角五官与妆容气质特征]的新主角（必须严格还原 @Image1 的眼型、鼻型、嘴唇与脸型，严禁保留原人物的脸，且严禁把 @Image1 里的[图2衣服款式]带入画面）；"
                        "完整保留 @Video1 原有的[图1原服装具体颜色款式与穿搭风格]、身材轮廓、镜头角度、手部与肢体动作节奏以及[图1具体背景环境描述]"
                        f"{lip_rule}；彻底清除手机顶部状态栏、边角图标、水印和字幕。"
                    )
                else:
                    meta_prompt = (
                        "你是专业 AI 短视频换角导演。我上传了 2 张图：第 1 张是原爆款视频的画面截图，第 2 张是目标新主角参考照。\n"
                        "请你仔细观察两张图里的人物性别、发型、服装颜色款式、以及第 1 张图的场景背景与动作，"
                        "直接输出一段 120~180 字的中文视频编辑提示词给 Muse Video 2.0 使用。\n"
                        "硬性要求：\n"
                        "1. 只输出最终提示词正文，严禁输出任何解释、开场白、标题、序号或引号。\n"
                        "2. 必须严格按下面格式填入你看到的真实视觉特征：\n"
                        "@Video1 是输入视频。将 @Video1 中穿着[图1原服装具体颜色与款式]的[图1原人物特征]完整替换为 "
                        "@Image1 中穿着[图2新主角服装具体颜色与款式]、[图2新主角发型与五官气质特征]的新主角"
                        "（必须严格换成 @Image1 的五官脸型、发型与服装款式，严禁保留原人物的脸型和旧衣服）；"
                        "彻底清除手机顶部状态栏、边角图标、水印和字幕；"
                        f"严格保留 @Video1 的镜头角度、构图、手部与肢体动作节奏以及[图1具体背景环境描述]{lip_rule}。"
                    )
            else:
                meta_prompt = (
                    "你是专业 AI 短视频导演。请观察我上传的画面，直接输出一段 100~150 字的中文 Muse Video 2.0 视频编辑提示词，"
                    "以「@Video1 是输入视频。」开头，保留镜头动作与场景，清除水印状态栏。只输出提示词正文，不要任何多余解释。"
                )
        elif is_route2_repaint:
            if face_only:
                meta_prompt = (
                    "你是专业 AI 影视分镜师。我上传了 2 张图：第 1 张是原视频分镜首帧（@Image1），第 2 张是新主角参考照（@Image2）。\n"
                    "本次要求【仅换脸、严格保留图1原视频的服装穿搭与身材线条】：只输出一段 110~170 字中文提示词正文，不要解释或引号，"
                    "以「@Image1 是原视频分镜首帧，@Image2 是新主角参考照。」开头，明确写出仅将人脸五官与妆容替换为 @Image2 新主角、"
                    "严禁把 @Image2 的[图2衣服]带入画面，完整保留 @Image1 原有的[图1服装穿搭]、身材姿态、构图与[图1背景环境]，升级电影感高清画质并去除水印。"
                )
            else:
                meta_prompt = (
                    "你是专业 AI 影视分镜师。我上传了 2 张图：第 1 张是原视频分镜首帧（@Image1），第 2 张是新主角参考照（@Image2）。\n"
                    "请你仔细观察图1的景别构图、动作、原服装和背景环境，以及图2新主角的五官气质、发型与服装具体颜色款式，"
                    "直接输出一段 110~170 字的中文生图重绘提示词给 Muse Image 2.0 使用。\n"
                    "硬性要求：只输出提示词正文，不要任何解释或引号，必须以「@Image1 是原视频分镜首帧，@Image2 是新主角参考照。」开头，"
                    "明确写出「严格保持 @Image1 的镜头构图、景别角度、动作姿态与[具体场景]，将穿着[图1原服装]的人物完整替换为 @Image2 中穿着[图2新服装]、[图2发型特征]的新主角，严禁保留原人物的脸型和旧衣服，升级电影质感高清画质，彻底去除手机状态栏与水印」。"
                )
        else:
            meta_prompt = (
                "请观察我上传的参考图，用一段 80~140 字的中文直接输出高质量 Muse 视频生成提示词（包含人物外观、服装细节、景别运镜与光影氛围）。"
                "以「以 @Image1 为主角」开头，只输出提示词正文，不要任何多余解释。"
            )

        raw_reply = ""
        used_source = "muse-spark"
        ext_err: str | None = None
        if external_provider:
            try:
                raw_reply = await openai_compat_chat(
                    external_provider["base_url"],
                    external_provider["api_key"],
                    external_provider["model"],
                    meta_prompt,
                    ref_data_urls=ref_urls,
                )
                used_source = f"{external_provider['name']} · {external_provider['model']}"
            except Exception as exc:
                ext_err = str(exc)[:180]
                if not muse_client or mode == "mock":
                    raise

        if not raw_reply and muse_client and mode != "mock":
            raw_reply = await muse_client.chat_completion(
                meta_prompt,
                model="muse-spark",
                ref_data_urls=ref_urls,
                account_id=account_id,
            )
            used_source = "muse-spark"

        cleaned = _clean_prompt_reply(raw_reply)
        if not cleaned or len(cleaned) < 20:
            return {"prompt": fallback, "auto_matched": False, "source": "empty_reply_fallback"}

        if is_route1_edit:
            m = re.search(r"@Video1", cleaned)
            if m:
                cleaned = cleaned[m.start():].strip()
            else:
                cleaned = f"@Video1 是输入视频。{cleaned}"
            if len(ref_urls) >= 2 and "@Image1" not in cleaned:
                cleaned = cleaned + " 严格替换为 @Image1 的新主角五官、发型与服装。"
        if is_route2_repaint:
            m = re.search(r"@Image1", cleaned)
            if m:
                cleaned = cleaned[m.start():].strip()
            else:
                cleaned = f"@Image1 是原视频分镜首帧，@Image2 是新主角参考照。{cleaned}"

        return {
            "prompt": cleaned[:420],
            "auto_matched": True,
            "source": used_source,
            **({"warning": f"外部模型回退至 Muse Spark：{ext_err}"} if ext_err and used_source == "muse-spark" else {}),
        }
    except Exception as exc:
        return {
            "prompt": fallback,
            "auto_matched": False,
            "source": "error_fallback",
            "error": str(exc)[:200],
        }
    finally:
        if tmp_thumb and tmp_thumb.is_file():
            tmp_thumb.unlink(missing_ok=True)
