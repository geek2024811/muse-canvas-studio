from __future__ import annotations

import asyncio
import base64
import io
import mimetypes
import subprocess
import uuid
import zipfile
from pathlib import Path
from typing import Sequence

from PIL import Image, ImageDraw

from ..config import ASSETS_DIR, EXPORTS_DIR, ensure_dirs, find_ffmpeg

ASPECT_DIMENSIONS: dict[str, tuple[int, int]] = {
    "9:16": (540, 960),
    "16:9": (960, 540),
    "1:1": (720, 720),
    "3:4": (600, 800),
    "4:3": (800, 600),
    "21:9": (1050, 450),
}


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

    # Vertical smooth gradient
    for y in range(h):
        t = y / max(1, h - 1)
        r = int(c1[0] + (c2[0] - c1[0]) * t)
        g = int(c1[1] + (c2[1] - c1[1]) * t)
        b = int(c1[2] + (c2[2] - c1[2]) * t)
        draw.line([(0, y), (w, y)], fill=(r, g, b))

    # Neon street light circles & graphic lines
    cx = int(w * (0.28 + 0.14 * (variant_index % 3)))
    cy = int(h * 0.24)
    rad = int(min(w, h) * 0.22)
    draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=accent, width=4)
    draw.line([(0, int(h * 0.72)), (w, int(h * 0.62))], fill=accent, width=3)

    # Stylized dancer figure silhouette in center
    fx, fy = w // 2, int(h * 0.34)
    head_r = int(min(w, h) * 0.075)
    draw.ellipse([fx - head_r, fy - head_r, fx + head_r, fy + head_r], fill=(253, 230, 138))
    # Ponytail
    draw.polygon(
        [(fx + head_r - 4, fy - head_r // 2), (fx + head_r * 2, fy + head_r), (fx + head_r, fy + head_r + 12)],
        fill=(15, 23, 42),
    )
    # Cropped hoodie torso
    body_w = int(min(w, h) * 0.22)
    body_h = int(h * 0.17)
    draw.rounded_rectangle(
        [fx - body_w // 2, fy + head_r + 8, fx + body_w // 2, fy + head_r + 8 + body_h],
        radius=18,
        fill=(17, 24, 39),
        outline=(71, 85, 105),
        width=2,
    )
    # Cargo pants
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
    # Sneakers
    draw.rounded_rectangle([fx - body_w // 2 - 14, pants_bot - 6, fx - 8, pants_bot + 16], radius=6, fill=(248, 250, 252))
    draw.rounded_rectangle([fx + 8, pants_bot - 6, fx + body_w // 2 + 14, pants_bot + 16], radius=6, fill=(248, 250, 252))

    # Top badge banner
    draw.rounded_rectangle([24, 24, w - 24, 72], radius=16, fill=(15, 23, 42))
    draw.text((40, 40), f"Muse Image 2.0 | Variant #{variant_index} ({aspect_ratio})", fill=(248, 250, 252))
    draw.rounded_rectangle([24, h - 54, int(w * 0.65), h - 42], radius=6, fill=accent)

    filename = f"mock_img_{uuid.uuid4().hex[:8]}_v{variant_index}.png"
    out_path = ASSETS_DIR / filename
    img.save(out_path, format="PNG", optimize=True)
    return filename, out_path, out_path.stat().st_size


def _run_ffmpeg_sync(args: list[str]) -> tuple[int, str]:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return 1, "FFmpeg 未安装"
    proc = subprocess.run(
        [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", *args],
        capture_output=True,
        text=True,
        timeout=180,
    )
    return proc.returncode, (proc.stderr or "").strip()


async def generate_mock_video(
    shot_index: int,
    aspect_ratio: str = "9:16",
    ref_image_path: Path | None = None,
    clip_seconds: float = 2.5,
) -> tuple[str, Path, int]:
    """Generate a real playable MP4 clip via FFmpeg (animating the locked ref image if available)."""
    ensure_dirs()
    w, h = ASPECT_DIMENSIONS.get(aspect_ratio, (540, 960))
    # Ensure even dimensions for libx264
    w -= w % 2
    h -= h % 2
    filename = f"mock_vid_shot{shot_index}_{uuid.uuid4().hex[:8]}.mp4"
    out_path = ASSETS_DIR / filename

    tones = [440, 523, 659, 587]
    freq = tones[(shot_index - 1) % len(tones)]

    if ref_image_path and ref_image_path.is_file():
        # Gentle zoom/pan effect over the chosen reference image + subtle audio track
        vf = (
            f"scale={w}:{h}:force_original_aspect_ratio=increase,"
            f"crop={w}:{h},"
            f"hue=h='t*{18 * shot_index}':s=1.08,"
            f"format=yuv420p"
        )
        args = [
            "-loop", "1",
            "-t", str(clip_seconds),
            "-i", str(ref_image_path),
            "-f", "lavfi",
            "-t", str(clip_seconds),
            "-i", f"sine=frequency={freq}:sample_rate=48000",
            "-vf", vf,
            "-af", "volume=0.04",
            "-r", "24",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-pix_fmt", "yuv420p",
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
            "-c:a", "aac",
            "-shortest",
            str(out_path),
        ]

    code, err = await asyncio.to_thread(_run_ffmpeg_sync, args)
    if code != 0 or not out_path.is_file():
        raise RuntimeError(f"FFmpeg 生成演示视频失败: {err}")
    return filename, out_path, out_path.stat().st_size


async def stitch_videos_ffmpeg(
    video_paths: Sequence[Path],
    aspect_ratio: str = "9:16",
) -> tuple[str, Path, int]:
    """Normalize resolution/fps/audio across clips (even from different Muse accounts) and concat into one MP4."""
    ensure_dirs()
    valid = [p for p in video_paths if p and p.is_file()]
    if not valid:
        raise RuntimeError("没有可拼接的上游视频文件")

    w, h = ASPECT_DIMENSIONS.get(aspect_ratio, (540, 960))
    w -= w % 2
    h -= h % 2
    filename = f"export_stitched_{uuid.uuid4().hex[:8]}.mp4"
    out_path = EXPORTS_DIR / filename

    if len(valid) == 1:
        # Still normalize cleanly so output is guaranteed browser-playable H.264/AAC
        args = [
            "-i", str(valid[0]),
            "-vf", f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p",
            "-c:v", "libx264",
            "-preset", "fast",
            "-c:a", "aac",
            "-ar", "48000",
            "-ac", "2",
            str(out_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args)
        if code != 0:
            # Fallback if input had no audio stream
            args_no_audio = [
                "-i", str(valid[0]),
                "-f", "lavfi", "-t", "0.1", "-i", "anullsrc=r=48000:cl=stereo",
                "-vf", f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p",
                "-c:v", "libx264", "-preset", "fast", "-c:a", "aac", "-shortest",
                str(out_path),
            ]
            code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_no_audio)
        if code != 0:
            raise RuntimeError(f"FFmpeg 导出单段视频失败: {err}")
        return filename, out_path, out_path.stat().st_size

    # Multi-clip normalized concatenation (video+audio safe: handle clips with or without audio)
    # First attempt with audio streams; fallback to video-only concat if any clip has no audio
    input_args: list[str] = []
    v_filters: list[str] = []
    concat_in_av: list[str] = []
    concat_in_v: list[str] = []
    for idx, p in enumerate(valid):
        input_args.extend(["-i", str(p)])
        v_filters.append(
            f"[{idx}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v{idx}]"
        )
        concat_in_av.append(f"[v{idx}][{idx}:a]")
        concat_in_v.append(f"[v{idx}]")

    fc_av = ";".join(v_filters) + f";{''.join(concat_in_av)}concat=n={len(valid)}:v=1:a=1[vout][aout]"
    args_av = [
        *input_args,
        "-filter_complex", fc_av,
        "-map", "[vout]",
        "-map", "[aout]",
        "-c:v", "libx264",
        "-preset", "fast",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-ar", "48000",
        "-ac", "2",
        str(out_path),
    ]
    code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_av)
    if code != 0:
        # Video-only concat fallback if some Muse clip has no audio stream
        fc_v = ";".join(v_filters) + f";{''.join(concat_in_v)}concat=n={len(valid)}:v=1:a=0[vout]"
        args_v = [
            *input_args,
            "-filter_complex", fc_v,
            "-map", "[vout]",
            "-c:v", "libx264",
            "-preset", "fast",
            "-pix_fmt", "yuv420p",
            str(out_path),
        ]
        code, err = await asyncio.to_thread(_run_ffmpeg_sync, args_v)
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
