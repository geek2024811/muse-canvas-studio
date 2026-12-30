from __future__ import annotations

import asyncio
import base64
import io
import mimetypes
import re
import subprocess
import uuid
import zipfile
from pathlib import Path
from typing import Any, Sequence

from PIL import Image, ImageDraw, ImageFilter, ImageOps

from ..config import ASSETS_DIR, EXPORTS_DIR, ensure_dirs, find_ffmpeg

ASPECT_DIMENSIONS: dict[str, tuple[int, int]] = {
    "9:16": (540, 960),
    "16:9": (960, 540),
    "1:1": (720, 720),
    "3:4": (600, 800),
    "4:3": (800, 600),
    "21:9": (1050, 450),
}

EXPORT_DIMENSIONS: dict[str, tuple[int, int]] = {
    "9:16": (720, 1280),
    "16:9": (1280, 720),
    "1:1": (1024, 1024),
    "3:4": (768, 1024),
    "4:3": (1024, 768),
    "21:9": (1440, 616),
}

SUPPORTED_RATIOS: list[tuple[str, float]] = [
    ("9:16", 9 / 16),
    ("3:4", 3 / 4),
    ("1:1", 1.0),
    ("4:3", 4 / 3),
    ("16:9", 16 / 9),
    ("21:9", 21 / 9),
]


def _closest_aspect_ratio(w: int, h: int) -> str:
    if w <= 0 or h <= 0:
        return "9:16"
    ratio = w / h
    return min(SUPPORTED_RATIOS, key=lambda kv: abs(kv[1] - ratio))[0]


def resolve_local_media_path(url_or_path: str | None) -> Path | None:
    if not url_or_path:
        return None
    if url_or_path.startswith("/media/assets/"):
        p = ASSETS_DIR / Path(url_or_path).name
        return p if p.is_file() else None
    if url_or_path.startswith("/media/exports/"):
        p = EXPORTS_DIR / Path(url_or_path).name
        return p if p.is_file() else None
    p = Path(url_or_path)
    return p if p.is_file() else None


def file_to_data_url(file_path: Path, max_bytes: int = 3_200_000) -> str:
    """Read local image/media and encode as Data URL (pre-compressing oversized images for Muse 8 MiB budget)."""
    mime, _ = mimetypes.guess_type(str(file_path))
    mime = mime or "application/octet-stream"
    raw = file_path.read_bytes()

    if mime.startswith("image/") and len(raw) > max_bytes:
        try:
            with Image.open(io.BytesIO(raw)) as img:
                rgb = img.convert("RGB")
                rgb.thumbnail((1536, 1536))
                buf = io.BytesIO()
                rgb.save(buf, format="JPEG", quality=86, optimize=True)
                raw = buf.getvalue()
                mime = "image/jpeg"
        except Exception:
            pass

    b64 = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{b64}"


def _run_ffmpeg_sync(args: list[str], capture_stderr: bool = True) -> tuple[int, str]:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return 1, "FFmpeg 未安装"
    proc = subprocess.run(
        [ffmpeg, "-y", "-hide_banner", *(["-loglevel", "error"] if not capture_stderr else []), *args],
        capture_output=True,
        text=True,
        timeout=240,
    )
    err = (proc.stderr or "").strip()
    if len(err) > 600:
        err = "...(日志过长已截断)\n" + err[-600:]
    return proc.returncode, err


def probe_video_duration_ms(video_path: Path) -> int:
    """Probe video duration in milliseconds using ffmpeg stderr output (no separate ffprobe needed)."""
    ffmpeg = find_ffmpeg()
    if not ffmpeg or not video_path.is_file():
        return 10000
    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", str(video_path)],
        capture_output=True,
        text=True,
        timeout=30,
    )
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
    if not m:
        return 10000
    hh, mm, ss = int(m.group(1)), int(m.group(2)), float(m.group(3))
    return max(500, int((hh * 3600 + mm * 60 + ss) * 1000))


def probe_video_dimensions(video_path: Path) -> tuple[int, int]:
    """Probe effective display width & height (accounting for phone displaymatrix 90/-90/270 rotation)."""
    ffmpeg = find_ffmpeg()
    if not ffmpeg or not video_path.is_file():
        return 720, 1280
    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", str(video_path)],
        capture_output=True,
        text=True,
        timeout=30,
    )
    stderr = proc.stderr or ""
    m = re.search(r"Video:.*?,\s*(\d{2,5})x(\d{2,5})", stderr)
    if not m:
        return 720, 1280
    w, h = int(m.group(1)), int(m.group(2))
    # Phone-shot portrait clips are often stored 1920x1080 with +/-90 or 270 rotation metadata
    if re.search(r"displaymatrix:\s*rotation\s*of\s*-?(?:90|270)(?:\.0+)?\b|rotate\s*:\s*-?(?:90|270)\b", stderr, re.I):
        w, h = h, w
    return w, h


def probe_video_aspect_ratio(video_path: Path) -> str:
    """Detect closest supported aspect ratio from video dimensions (respecting rotation metadata)."""
    w, h = probe_video_dimensions(video_path)
    return _closest_aspect_ratio(w, h)


def probe_image_aspect_ratio(image_path: Path) -> tuple[str, int, int]:
    """Detect closest supported aspect ratio from an image (respecting EXIF orientation)."""
    try:
        with Image.open(image_path) as img:
            img = ImageOps.exif_transpose(img)
            w, h = img.size
            return _closest_aspect_ratio(w, h), w, h
    except Exception:
        return "9:16", 0, 0


def probe_media_metadata(file_path: Path, kind: str) -> dict[str, Any]:
    """Return probed aspect_ratio, width, height, and duration_ms for uploaded images/videos."""
    if kind == "video":
        w, h = probe_video_dimensions(file_path)
        dur_ms = probe_video_duration_ms(file_path)
        return {
            "aspect_ratio": _closest_aspect_ratio(w, h),
            "width": w,
            "height": h,
            "duration_ms": dur_ms,
        }
    if kind == "image":
        ar, w, h = probe_image_aspect_ratio(file_path)
        return {"aspect_ratio": ar, "width": w, "height": h, "duration_ms": None}
    return {"aspect_ratio": None, "width": None, "height": None, "duration_ms": None}


def extract_portrait_headshot(image_path: Path) -> tuple[str, Path, int, dict[str, Any]]:
    """Zero-dependency lossless Pillow upper-center 3:4 vertical crop (0 API quota, no heavy ML packages)."""
    ensure_dirs()
    with Image.open(image_path) as raw_im:
        im = ImageOps.exif_transpose(raw_im).convert("RGB")
        w, h = im.size

    target_ratio = 3.0 / 4.0
    if w / max(1, h) > target_ratio:
        crop_h = float(h)
        crop_w = crop_h * target_ratio
    else:
        crop_w = float(w)
        crop_h = min(float(h), crop_w / target_ratio)
    left = (w - crop_w) * 0.5
    top = 0.0

    box = (int(round(left)), int(round(top)), int(round(left + crop_w)), int(round(top + crop_h)))
    cropped = im.crop(box)
    if cropped.height > 1440:
        cropped.thumbnail((1080, 1440), Image.Resampling.LANCZOS)

    fname = f"headshot_{uuid.uuid4().hex[:8]}.jpg"
    out_path = ASSETS_DIR / fname
    cropped.save(out_path, format="JPEG", quality=94, optimize=True)
    cw, ch = cropped.size
    return (
        fname,
        out_path,
        out_path.stat().st_size,
        {
            "aspect_ratio": _closest_aspect_ratio(cw, ch),
            "width": cw,
            "height": ch,
        },
    )


def extract_video_thumbnail(video_path: Path, at_sec: float = 0.2) -> tuple[str, Path] | None:
    """Extract a crisp JPEG thumbnail frame from a local video."""
    ensure_dirs()
    fname = f"thumb_{uuid.uuid4().hex[:8]}.jpg"
    out_path = ASSETS_DIR / fname
    code, _ = _run_ffmpeg_sync(
        ["-ss", f"{max(0.0, at_sec):.3f}", "-i", str(video_path), "-frames:v", "1", "-q:v", "3", str(out_path)],
        capture_stderr=False,
    )
    if code == 0 and out_path.is_file() and out_path.stat().st_size > 0:
        return fname, out_path
    return None


def extract_video_tail_frame(video_path: Path) -> tuple[str, Path, int] | None:
    """Extract the final crisp frame (~0.12s before end) from a generated clip to anchor the next shot's continuity."""
    ensure_dirs()
    dur_ms = probe_video_duration_ms(video_path)
    seek_sec = max(0.0, (dur_ms / 1000.0) - 0.12)
    fname = f"tail_{uuid.uuid4().hex[:8]}.jpg"
    out_path = ASSETS_DIR / fname
    code, _ = _run_ffmpeg_sync(
        ["-ss", f"{seek_sec:.3f}", "-i", str(video_path), "-frames:v", "1", "-q:v", "2", str(out_path)],
        capture_stderr=False,
    )
    if code == 0 and out_path.is_file() and out_path.stat().st_size > 512:
        return fname, out_path, out_path.stat().st_size
    out_path.unlink(missing_ok=True)
    return None


def extract_audio_track(video_path: Path) -> tuple[str, Path, int] | None:
    """Extract full audio track from source video as AAC/M4A for later BGM/original voice restoration."""
    ensure_dirs()
    fname = f"audio_{uuid.uuid4().hex[:8]}.m4a"
    out_path = ASSETS_DIR / fname
    code, _ = _run_ffmpeg_sync(
        ["-i", str(video_path), "-vn", "-c:a", "aac", "-b:a", "192k", str(out_path)],
        capture_stderr=False,
    )
    if code == 0 and out_path.is_file() and out_path.stat().st_size > 512:
        return fname, out_path, out_path.stat().st_size
    out_path.unlink(missing_ok=True)
    return None


async def prepare_video_ref_data_url(
    video_path: Path,
    strip_audio: bool = False,
    max_bytes: int = 34 * 1024 * 1024,
) -> str:
    """Prepare a reference MP4 for muse2api (@Video1): optionally strip audio and ensure <= 34 MiB."""
    target = video_path
    tmp_path: Path | None = None
    needs_transcode = strip_audio or (video_path.stat().st_size > max_bytes)
    if needs_transcode:
        ensure_dirs()
        tmp_path = ASSETS_DIR / f"refvid_{uuid.uuid4().hex[:8]}.mp4"
        args = [
            "-i", str(video_path),
            "-vf", "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "24",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            *(["-an"] if strip_audio else ["-c:a", "aac", "-b:a", "128k"]),
            str(tmp_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args, False)
        if code == 0 and tmp_path.is_file() and tmp_path.stat().st_size > 0:
            target = tmp_path
        else:
            if tmp_path:
                tmp_path.unlink(missing_ok=True)
            if video_path.stat().st_size > 40 * 1024 * 1024:
                raise RuntimeError(f"参考视频超过 40 MiB 且压缩失败: {err}")

    try:
        raw = target.read_bytes()
        b64 = base64.b64encode(raw).decode("ascii")
        return f"data:video/mp4;base64,{b64}"
    finally:
        if tmp_path and tmp_path.is_file():
            tmp_path.unlink(missing_ok=True)


def _detect_scene_cuts_ms(video_path: Path, threshold: float, total_ms: int) -> list[int]:
    """Detect scene cut timestamps (ms) using FFmpeg scene score filter."""
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return [0, total_ms]
    proc = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-i", str(video_path),
            "-filter:v", f"select='gt(scene,{threshold:.2f})',showinfo",
            "-f", "null",
            "-",
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    cuts = [0]
    for m in re.finditer(r"pts_time:(\d+(?:\.\d+)?)", proc.stderr or ""):
        ms = int(float(m.group(1)) * 1000)
        if ms - cuts[-1] >= 1200 and total_ms - ms >= 1000:
            cuts.append(ms)
    cuts.append(total_ms)
    return cuts


async def split_video_into_shots(
    video_path: Path,
    mode: str = "segment",
    segment_seconds: int = 10,
    scene_threshold: float = 0.25,
    strip_audio: bool = True,
    max_shots: int = 8,
) -> dict[str, Any]:
    """Split source viral video via local FFmpeg (0 cost) into shots + keyframes + extracted original audio."""
    ensure_dirs()
    total_ms = await asyncio.to_thread(probe_video_duration_ms, video_path)
    aspect_ratio = await asyncio.to_thread(probe_video_aspect_ratio, video_path)
    audio_info = await asyncio.to_thread(extract_audio_track, video_path)

    seg_ms = max(4, min(28, int(segment_seconds or 10))) * 1000
    boundaries: list[int] = [0]

    if mode == "scene":
        detected = await asyncio.to_thread(_detect_scene_cuts_ms, video_path, scene_threshold, total_ms)
        if len(detected) > 2:
            boundaries = detected
        else:
            # Smooth 1-take video: fall back to clean balanced segments
            cur = 0
            while cur + seg_ms < total_ms - 800:
                cur += seg_ms
                boundaries.append(cur)
            boundaries.append(total_ms)
    else:
        # 'segment' mode: keep whole if <= seg_ms + 1.5s, otherwise divide evenly into <= seg_ms chunks
        if total_ms <= seg_ms + 1500:
            boundaries = [0, total_ms]
        else:
            num_chunks = min(max_shots, max(2, (total_ms + seg_ms - 1) // seg_ms))
            step = total_ms // num_chunks
            for i in range(1, num_chunks):
                boundaries.append(i * step)
            boundaries.append(total_ms)

    # Cap max shots cleanly
    if len(boundaries) - 1 > max_shots:
        trimmed = [boundaries[0]]
        stride = (len(boundaries) - 1) / max_shots
        for i in range(1, max_shots):
            trimmed.append(boundaries[int(round(i * stride))])
        trimmed.append(boundaries[-1])
        boundaries = trimmed

    shots: list[dict[str, Any]] = []
    for idx in range(len(boundaries) - 1):
        start_ms = boundaries[idx]
        end_ms = boundaries[idx + 1]
        dur_ms = max(500, end_ms - start_ms)
        start_s = start_ms / 1000.0
        dur_s = dur_ms / 1000.0

        clip_name = f"split_s{idx + 1}_{uuid.uuid4().hex[:8]}.mp4"
        clip_path = ASSETS_DIR / clip_name
        clip_args = [
            "-ss", f"{start_s:.3f}",
            "-t", f"{dur_s:.3f}",
            "-i", str(video_path),
            "-vf", "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "22",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            *(["-an"] if strip_audio else ["-c:a", "aac", "-ar", "48000", "-ac", "2"]),
            str(clip_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, clip_args, False)
        if code != 0 or not clip_path.is_file():
            raise RuntimeError(f"FFmpeg 切分第 {idx + 1} 段视频失败: {err}")

        # Extract crisp keyframe at 15% into the shot (avoids transition blur at frame 0)
        kf_name = f"keyframe_s{idx + 1}_{uuid.uuid4().hex[:8]}.jpg"
        kf_path = ASSETS_DIR / kf_name
        kf_offset = min(0.25, dur_s * 0.15)
        await asyncio.to_thread(
            _run_ffmpeg_sync,
            ["-ss", f"{kf_offset:.3f}", "-i", str(clip_path), "-frames:v", "1", "-q:v", "2", str(kf_path)],
            False,
        )

        shots.append(
            {
                "index": idx + 1,
                "start_ms": start_ms,
                "duration_ms": dur_ms,
                "duration_sec": max(4, min(30, int(round(dur_s)))),
                "clip_filename": clip_name,
                "clip_path": str(clip_path),
                "clip_size": clip_path.stat().st_size,
                "keyframe_filename": kf_name if kf_path.is_file() else None,
                "keyframe_path": str(kf_path) if kf_path.is_file() else None,
                "keyframe_size": kf_path.stat().st_size if kf_path.is_file() else 0,
            }
        )

    return {
        "total_duration_ms": total_ms,
        "aspect_ratio": aspect_ratio,
        "stripped_audio": strip_audio,
        "extracted_audio": (
            {"filename": audio_info[0], "path": str(audio_info[1]), "size": audio_info[2]}
            if audio_info
            else None
        ),
        "shots": shots,
    }


def generate_mock_image(
    title: str,
    variant_index: int = 1,
    aspect_ratio: str = "9:16",
) -> tuple[str, Path, int]:
    """Generate a high-craft local stylized PNG candidate poster for Mock mode."""
    ensure_dirs()
    w, h = ASPECT_DIMENSIONS.get(aspect_ratio, (540, 960))
    palettes = [
        ((26, 23, 72), (118, 43, 28), (245, 158, 11)),
        ((15, 29, 58), (11, 86, 75), (56, 189, 248)),
        ((56, 20, 68), (138, 38, 92), (244, 114, 182)),
        ((24, 34, 48), (68, 52, 128), (167, 139, 250)),
    ]
    c1, c2, accent = palettes[(variant_index - 1) % len(palettes)]

    img = Image.new("RGB", (w, h), c1)
    draw = ImageDraw.Draw(img)

    for y in range(h):
        t = y / max(1, h - 1)
        r = int(c1[0] + (c2[0] - c1[0]) * t)
        g = int(c1[1] + (c2[1] - c1[1]) * t)
        b = int(c1[2] + (c2[2] - c1[2]) * t)
        draw.line([(0, y), (w, y)], fill=(r, g, b))

    cx = int(w * (0.28 + 0.14 * (variant_index % 3)))
    cy = int(h * 0.24)
    rad = int(min(w, h) * 0.22)
    draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=accent, width=4)
    draw.line([(0, int(h * 0.72)), (w, int(h * 0.62))], fill=accent, width=3)

    fx, fy = w // 2, int(h * 0.34)
    head_r = int(min(w, h) * 0.075)
    draw.ellipse([fx - head_r, fy - head_r, fx + head_r, fy + head_r], fill=(253, 230, 138))
    draw.polygon(
        [(fx + head_r - 4, fy - head_r // 2), (fx + head_r * 2, fy + head_r), (fx + head_r, fy + head_r + 12)],
        fill=(15, 23, 42),
    )
    body_w = int(min(w, h) * 0.22)
    body_h = int(h * 0.17)
    draw.rounded_rectangle(
        [fx - body_w // 2, fy + head_r + 8, fx + body_w // 2, fy + head_r + 8 + body_h],
        radius=18,
        fill=(17, 24, 39),
        outline=(71, 85, 105),
        width=2,
    )
    pants_top = fy + head_r + 16 + body_h
    pants_bot = int(h * 0.86)
    draw.polygon(
        [
            (fx - body_w // 2 + 6, pants_top),
            (fx + body_w // 2 - 6, pants_top),
            (fx + body_w // 2 + 14, pants_bot),
            (fx + 10, pants_bot),
            (fx, pants_top + (pants_bot - pants_top) // 2),
            (fx - 10, pants_bot),
            (fx - body_w // 2 - 14, pants_bot),
        ],
        fill=(30, 41, 59),
    )
    draw.rounded_rectangle([fx - body_w // 2 - 14, pants_bot - 6, fx - 8, pants_bot + 16], radius=6, fill=(248, 250, 252))
    draw.rounded_rectangle([fx + 8, pants_bot - 6, fx + body_w // 2 + 14, pants_bot + 16], radius=6, fill=(248, 250, 252))

    draw.rounded_rectangle([24, 24, w - 24, 72], radius=16, fill=(15, 23, 42))
    draw.text((40, 40), f"Muse Image 2.0 | Variant #{variant_index} ({aspect_ratio})", fill=(248, 250, 252))
    draw.rounded_rectangle([24, h - 54, int(w * 0.65), h - 42], radius=6, fill=accent)

    filename = f"mock_img_{uuid.uuid4().hex[:8]}_v{variant_index}.png"
    out_path = ASSETS_DIR / filename
    img.save(out_path, format="PNG", optimize=True)
    return filename, out_path, out_path.stat().st_size


async def generate_mock_video(
    shot_index: int,
    aspect_ratio: str = "9:16",
    ref_image_path: Path | None = None,
    clip_seconds: float = 2.5,
) -> tuple[str, Path, int]:
    """Generate a real playable MP4 clip via FFmpeg (animating the locked ref image if available)."""
    ensure_dirs()
    w, h = ASPECT_DIMENSIONS.get(aspect_ratio, (540, 960))
    w -= w % 2
    h -= h % 2
    filename = f"mock_vid_shot{shot_index}_{uuid.uuid4().hex[:8]}.mp4"
    out_path = ASSETS_DIR / filename

    tones = [440, 523, 659, 587]
    freq = tones[(shot_index - 1) % len(tones)]

    tmp_small_img: Path | None = None
    if ref_image_path and ref_image_path.is_file():
        # Pre-resize large uploaded PNG/JPG with Pillow so FFmpeg encodes in <0.5s instead of stalling on 4K PNGs
        try:
            tmp_small_img = ASSETS_DIR / f"_tmp_mock_{uuid.uuid4().hex[:8]}.jpg"
            with Image.open(ref_image_path) as im:
                rgb = im.convert("RGB")
                src_w, src_h = rgb.size
                scale = max(w / max(1, src_w), h / max(1, src_h))
                nw, nh = max(w, int(round(src_w * scale))), max(h, int(round(src_h * scale)))
                rgb = rgb.resize((nw, nh), Image.Resampling.LANCZOS)
                left, top = (nw - w) // 2, (nh - h) // 2
                rgb = rgb.crop((left, top, left + w, top + h))
                rgb.save(tmp_small_img, format="JPEG", quality=88)
        except Exception:
            tmp_small_img = None

    img_input = tmp_small_img if (tmp_small_img and tmp_small_img.is_file()) else ref_image_path
    if img_input and img_input.is_file():
        vf = f"hue=h='t*{18 * shot_index}':s=1.08,format=yuv420p"
        args = [
            "-framerate", "24",
            "-loop", "1",
            "-t", str(clip_seconds),
            "-i", str(img_input),
            "-f", "lavfi",
            "-t", str(clip_seconds),
            "-i", f"sine=frequency={freq}:sample_rate=48000",
            "-vf", vf,
            "-af", "volume=0.04",
            "-r", "24",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-c:a", "aac",
            "-shortest",
            str(out_path),
        ]
    else:
        colors = ["0x1e293b", "0x312e81", "0x7c2d12", "0x064e3b"]
        col = colors[(shot_index - 1) % len(colors)]
        args = [
            "-f", "lavfi",
            "-t", str(clip_seconds),
            "-i", f"color=c={col}:s={w}x{h}:r=24",
            "-f", "lavfi",
            "-t", str(clip_seconds),
            "-i", f"sine=frequency={freq}:sample_rate=48000",
            "-af", "volume=0.04",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-c:a", "aac",
            "-shortest",
            str(out_path),
        ]

    try:
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args, False)
    finally:
        if tmp_small_img and tmp_small_img.is_file():
            tmp_small_img.unlink(missing_ok=True)
    if code != 0 or not out_path.is_file():
        raise RuntimeError(f"FFmpeg 生成演示视频失败: {err}")
    return filename, out_path, out_path.stat().st_size


async def stitch_videos_ffmpeg(
    video_paths: Sequence[Path],
    aspect_ratio: str = "9:16",
    trim_durations_ms: Sequence[int | None] | None = None,
    replace_audio_path: Path | None = None,
    seam_blend_sec: float = 0.0,
) -> tuple[str, Path, int]:
    """Normalize resolution/fps/audio, frame-accurate beat-trim, optional subtle xfade seam blending, and restore BGM."""
    ensure_dirs()
    valid: list[tuple[Path, int | None]] = []
    for idx, p in enumerate(video_paths):
        if p and p.is_file():
            trim_ms = trim_durations_ms[idx] if (trim_durations_ms and idx < len(trim_durations_ms)) else None
            valid.append((p, trim_ms))
    if not valid:
        raise RuntimeError("没有可拼接的上游视频文件")

    if not aspect_ratio or aspect_ratio == "auto":
        aspect_ratio = await asyncio.to_thread(probe_video_aspect_ratio, valid[0][0])

    w, h = EXPORT_DIMENSIONS.get(aspect_ratio, (720, 1280))
    w -= w % 2
    h -= h % 2
    filename = f"export_stitched_{uuid.uuid4().hex[:8]}.mp4"
    out_path = EXPORTS_DIR / filename
    use_external_audio = bool(replace_audio_path and replace_audio_path.is_file())
    blend = max(0.0, min(0.4, float(seam_blend_sec or 0.0)))

    # Probe actual durations of all input clips for exact xfade offset math & beat-sync safety
    actual_secs: list[float] = []
    for p, _ in valid:
        dms = await asyncio.to_thread(probe_video_duration_ms, p)
        actual_secs.append(max(0.5, dms / 1000.0))

    # Determine per-clip effective target duration (honoring trim_ms when requested)
    target_secs: list[float] = []
    for idx, (_, trim_ms) in enumerate(valid):
        if trim_ms and trim_ms >= 500:
            target_secs.append(min(actual_secs[idx], trim_ms / 1000.0))
        else:
            target_secs.append(actual_secs[idx])

    # Determine whether xfade seam blending can run safely across all seams
    use_xfade = blend >= 0.05 and len(valid) > 1 and all(s > blend + 0.35 for s in target_secs)

    input_args: list[str] = []
    v_filters: list[str] = []
    a_filters: list[str] = []
    concat_in_av: list[str] = []
    concat_in_v: list[str] = []
    clip_durs_for_xfade: list[float] = []

    for idx, (p, _trim_ms) in enumerate(valid):
        input_args.extend(["-i", str(p)])
        # If using xfade and not the last clip, keep an extra `blend` tail if source clip allows it,
        # so total stitched length stays strictly synced with original audio!
        if use_xfade and idx < len(valid) - 1:
            clip_dur = min(actual_secs[idx], target_secs[idx] + blend)
        else:
            clip_dur = target_secs[idx]
        clip_durs_for_xfade.append(clip_dur)

        v_filters.append(
            f"[{idx}:v]trim=duration={clip_dur:.3f},setpts=PTS-STARTPTS,"
            f"scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v{idx}]"
        )
        a_filters.append(
            f"[{idx}:a]atrim=duration={clip_dur:.3f},asetpts=PTS-STARTPTS,"
            f"aresample=48000,afade=t=in:st=0:d=0.05[a{idx}]"
        )
        concat_in_av.append(f"[v{idx}][a{idx}]")
        concat_in_v.append(f"[v{idx}]")

    def _build_video_join_chain() -> tuple[str, str]:
        if len(valid) == 1:
            return ";".join(v_filters), "[v0]"
        if not use_xfade:
            return ";".join(v_filters) + f";{''.join(concat_in_v)}concat=n={len(valid)}:v=1:a=0[vout]", "[vout]"
        chain = list(v_filters)
        prev_label = "[v0]"
        cum_dur = clip_durs_for_xfade[0]
        for i in range(1, len(valid)):
            cur_fade = min(blend, max(0.05, cum_dur - 0.2), max(0.05, clip_durs_for_xfade[i] - 0.2))
            offset = max(0.1, cum_dur - cur_fade)
            out_label = "[vout]" if i == len(valid) - 1 else f"[vx{i}]"
            chain.append(
                f"{prev_label}[v{i}]xfade=transition=fade:duration={cur_fade:.3f}:offset={offset:.3f}{out_label}"
            )
            prev_label = out_label
            cum_dur = offset + clip_durs_for_xfade[i]
        return ";".join(chain), "[vout]"

    if use_external_audio:
        audio_in_idx = len(valid)
        fc, v_map = _build_video_join_chain()
        args_bgm = [
            *input_args,
            "-i", str(replace_audio_path),
            "-filter_complex", fc,
            "-map", v_map,
            "-map", f"{audio_in_idx}:a:0",
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "20",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            "-c:a", "aac",
            "-ar", "48000",
            "-ac", "2",
            "-shortest",
            str(out_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_bgm, False)
        if code == 0 and out_path.is_file():
            return filename, out_path, out_path.stat().st_size

    if len(valid) == 1:
        trim_d = target_secs[0]
        args = [
            *input_args,
            "-vf", f"trim=duration={trim_d:.3f},setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p",
            "-af", f"atrim=duration={trim_d:.3f},asetpts=PTS-STARTPTS,aresample=48000",
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "20",
            "-movflags", "+faststart",
            "-c:a", "aac",
            "-ar", "48000",
            "-ac", "2",
            str(out_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args, False)
        if code != 0:
            args_no_a = [
                *input_args,
                "-vf", f"trim=duration={trim_d:.3f},setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p",
                "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-movflags", "+faststart", "-an",
                str(out_path),
            ]
            code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_no_a, False)
        if code != 0:
            raise RuntimeError(f"FFmpeg 导出单段视频失败: {err}")
        return filename, out_path, out_path.stat().st_size

    # Multi-clip with native audio (or xfade video + concat audio)
    if use_xfade:
        v_fc, v_map = _build_video_join_chain()
        a_chain = list(a_filters)
        prev_a = "[a0]"
        for i in range(1, len(valid)):
            out_a = "[aout]" if i == len(valid) - 1 else f"[ax{i}]"
            a_chain.append(f"{prev_a}[a{i}]acrossfade=d={blend:.3f}:c1=tri:c2=tri{out_a}")
            prev_a = out_a
        fc_av = v_fc + ";" + ";".join(a_chain)
    else:
        fc_av = ";".join(v_filters + a_filters) + f";{''.join(concat_in_av)}concat=n={len(valid)}:v=1:a=1[vout][aout]"

    args_av = [
        *input_args,
        "-filter_complex", fc_av,
        "-map", "[vout]",
        "-map", "[aout]",
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "20",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        "-c:a", "aac",
        "-ar", "48000",
        "-ac", "2",
        str(out_path),
    ]
    code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_av, False)
    if code != 0:
        v_fc, v_map = _build_video_join_chain()
        args_v = [
            *input_args,
            "-filter_complex", v_fc,
            "-map", v_map,
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "20",
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            str(out_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_v, False)
        if code != 0:
            raise RuntimeError(f"FFmpeg 拼接视频失败: {err}")

    return filename, out_path, out_path.stat().st_size


def create_export_zip(
    file_entries: Sequence[tuple[str, Path]],
    text_entries: Sequence[tuple[str, str]] = (),
) -> tuple[str, Path, int]:
    ensure_dirs()
    filename = f"export_bundle_{uuid.uuid4().hex[:8]}.zip"
    out_path = EXPORTS_DIR / filename
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, p in file_entries:
            if p and p.is_file():
                zf.write(p, arcname=arcname)
        for arcname, content in text_entries:
            zf.writestr(arcname, content.encode("utf-8"))
    return filename, out_path, out_path.stat().st_size


_SLICE_LAYOUT_GRID: dict[str, tuple[int, int]] = {
    "horizontal_2": (2, 1),
    "horizontal_3": (3, 1),
    "horizontal_4": (4, 1),
    "horizontal_5": (5, 1),
    "grid_3x3": (3, 3),
}

_PANEL_ASPECT_VALUES: dict[str, float] = {
    "9:19": 9.0 / 19.0,
    "9:16": 9.0 / 16.0,
    "3:4": 3.0 / 4.0,
    "4:5": 4.0 / 5.0,
    "1:1": 1.0,
}


def slice_panoramic_art(
    image_path: Path,
    layout: str = "horizontal_5",
    panel_aspect: str = "auto",
    gutter_pct: float = 0.0,
    hd_upscale: bool = True,
) -> dict[str, Any]:
    """Slice a panoramic or grid artwork into crisp ordered HD panels + gallery preview + ZIP bundle."""
    ensure_dirs()
    cols, rows = _SLICE_LAYOUT_GRID.get(layout, (5, 1))
    gutter_ratio = max(0.0, min(0.05, float(gutter_pct or 0.0) / 100.0))

    with Image.open(image_path) as raw:
        im = ImageOps.exif_transpose(raw).convert("RGB")

    src_w, src_h = im.size
    if src_w < 32 or src_h < 32:
        raise ValueError("图片尺寸过小，无法切分")

    # Optional center-crop to match exact target platform panel aspect ratio
    target_panel_ar = _PANEL_ASPECT_VALUES.get((panel_aspect or "auto").strip())
    if target_panel_ar:
        # Total width includes cols panels + (cols - 1) gutters
        total_ar = target_panel_ar * (cols + (cols - 1) * gutter_ratio) / (rows + (rows - 1) * gutter_ratio)
        cur_ar = src_w / float(src_h)
        if cur_ar > total_ar * 1.005:
            new_w = max(cols * 16, int(round(src_h * total_ar)))
            left = max(0, (src_w - new_w) // 2)
            im = im.crop((left, 0, left + new_w, src_h))
        elif cur_ar < total_ar * 0.995:
            new_h = max(rows * 16, int(round(src_w / total_ar)))
            top = max(0, (src_h - new_h) // 2)
            im = im.crop((0, top, src_w, top + new_h))

    work_w, work_h = im.size
    panel_w_f = work_w / (cols + (cols - 1) * gutter_ratio)
    panel_h_f = work_h / (rows + (rows - 1) * gutter_ratio)
    gutter_w_f = panel_w_f * gutter_ratio
    gutter_h_f = panel_h_f * gutter_ratio

    # HD sharpening + safe upscaling floor (keeps narrow 5-split slices crisp on mobile/X/Xiaohongshu)
    min_panel_w = 1080 if cols <= 3 else 900
    uid = uuid.uuid4().hex[:8]
    slices_out: list[dict[str, Any]] = []
    pil_panels: list[Image.Image] = []
    zip_entries: list[tuple[str, Path]] = [(f"00_Full_{image_path.stem}{image_path.suffix or '.png'}", image_path)]

    idx = 0
    for r in range(rows):
        y0 = int(round(r * (panel_h_f + gutter_h_f)))
        y1 = min(work_h, int(round(y0 + panel_h_f)))
        if r == rows - 1 and gutter_ratio == 0:
            y1 = work_h
        for c in range(cols):
            idx += 1
            x0 = int(round(c * (panel_w_f + gutter_w_f)))
            x1 = min(work_w, int(round(x0 + panel_w_f)))
            if c == cols - 1 and gutter_ratio == 0:
                x1 = work_w
            crop = im.crop((x0, y0, max(x0 + 8, x1), max(y0 + 8, y1)))

            if hd_upscale and crop.width < min_panel_w:
                scale = min(2.5, min_panel_w / float(crop.width))
                nw = int(round(crop.width * scale))
                nh = int(round(crop.height * scale))
                crop = crop.resize((nw, nh), Image.Resampling.LANCZOS)
                crop = crop.filter(ImageFilter.UnsharpMask(radius=1.1, percent=85, threshold=2))

            fname = f"art_slice_{uid}_{idx:02d}.png"
            out_path = ASSETS_DIR / fname
            crop.save(out_path, format="PNG", optimize=True)
            pil_panels.append(crop)
            zip_entries.append((f"{idx:02d}_panel_{cols}x{rows}.png", out_path))
            slices_out.append(
                {
                    "index": idx,
                    "filename": fname,
                    "file_path": str(out_path),
                    "url": f"/media/assets/{fname}",
                    "width": crop.width,
                    "height": crop.height,
                    "size_bytes": out_path.stat().st_size,
                }
            )

    # Render realistic multi-panel gallery preview with crisp white dividers (matches X / IG / Xiaohongshu carousel look)
    thumb_h = 520 if rows == 1 else 260
    thumb_w = max(80, int(round(thumb_h * (pil_panels[0].width / float(max(1, pil_panels[0].height))))))
    gap_px = 10
    pad_px = 16
    prev_w = pad_px * 2 + cols * thumb_w + (cols - 1) * gap_px
    prev_h = pad_px * 2 + rows * thumb_h + (rows - 1) * gap_px
    preview_canvas = Image.new("RGB", (prev_w, prev_h), (248, 250, 252))

    p_i = 0
    for r in range(rows):
        for c in range(cols):
            resized = pil_panels[p_i].resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
            px = pad_px + c * (thumb_w + gap_px)
            py = pad_px + r * (thumb_h + gap_px)
            preview_canvas.paste(resized, (px, py))
            p_i += 1

    prev_fname = f"art_preview_{uid}.jpg"
    prev_path = ASSETS_DIR / prev_fname
    preview_canvas.save(prev_path, format="JPEG", quality=92, optimize=True)

    zip_fname = f"export_art_slices_{uid}.zip"
    zip_path = EXPORTS_DIR / zip_fname
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, fp in zip_entries:
            if fp and fp.is_file():
                zf.write(fp, arcname=arcname)

    return {
        "cols": cols,
        "rows": rows,
        "count": len(slices_out),
        "slices": slices_out,
        "preview_filename": prev_fname,
        "preview_path": str(prev_path),
        "preview_url": f"/media/assets/{prev_fname}",
        "preview_size": prev_path.stat().st_size,
        "zip_filename": zip_fname,
        "zip_path": str(zip_path),
        "zip_url": f"/media/exports/{zip_fname}",
        "zip_size": zip_path.stat().st_size,
        "full_width": work_w,
        "full_height": work_h,
    }
