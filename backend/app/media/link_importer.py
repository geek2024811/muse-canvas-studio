from __future__ import annotations

import ipaddress
import json
import re
import socket
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from ..config import ASSETS_DIR, ensure_dirs

MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1"
)
MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024

URL_RE = re.compile(r"https?://[^\s<>'\"`，。！？、；：【】（）]+", re.I)


class LinkImportError(RuntimeError):
    pass


def extract_first_url(raw_text: str) -> str:
    m = URL_RE.search(raw_text or "")
    if not m:
        raise LinkImportError("未在输入内容中识别到有效链接（请粘贴包含 https://... 的抖音分享口令或视频直链）")
    return m.group(0).rstrip(".,;:!?)】」》")


def _assert_public_http_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise LinkImportError("仅支持 http / https 公开链接")
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0"):
        raise LinkImportError("不支持导入本机内网地址")
    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                raise LinkImportError("不支持导入内网/保留地址链接")
    except LinkImportError:
        raise
    except Exception:
        pass


def _is_douyin_host(host: str) -> bool:
    h = (host or "").lower()
    return any(
        h == d or h.endswith("." + d)
        for d in ("douyin.com", "iesdouyin.com")
    )


def _sanitize_slug(text: str, fallback: str = "douyin") -> str:
    clean = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", (text or "").strip())
    clean = clean.strip("_")[:28]
    return clean or fallback


async def _stream_download(
    client: httpx.AsyncClient,
    url: str,
    out_path: Path,
    headers: dict[str, str],
) -> tuple[int, str]:
    size = 0
    ct = ""
    async with client.stream("GET", url, headers=headers) as resp:
        if resp.status_code >= 400:
            raise LinkImportError(f"下载媒体文件失败（HTTP {resp.status_code}）")
        ct = (resp.headers.get("content-type") or "").lower()
        with out_path.open("wb") as f:
            async for chunk in resp.aiter_bytes(chunk_size=65536):
                size += len(chunk)
                if size > MAX_DOWNLOAD_BYTES:
                    out_path.unlink(missing_ok=True)
                    raise LinkImportError("目标媒体超过 50 MB 上限，无法导入")
                f.write(chunk)
    return size, ct


async def _resolve_douyin(client: httpx.AsyncClient, start_url: str) -> dict[str, Any]:
    # Normalize desktop douyin.com/video/<id> URLs to mobile share page
    parsed = urlparse(start_url)
    target_url = start_url
    m_vid = re.search(r"/(?:video|note)/(\d{10,25})", parsed.path or "")
    if parsed.hostname and "iesdouyin.com" not in parsed.hostname.lower() and m_vid:
        target_url = f"https://www.iesdouyin.com/share/video/{m_vid.group(1)}/"

    resp = await client.get(target_url, headers={"User-Agent": MOBILE_UA})
    if resp.status_code >= 400:
        raise LinkImportError(f"访问抖音分享页失败（HTTP {resp.status_code}）")

    html = resp.text or ""
    rm = re.search(r"window\._ROUTER_DATA\s*=\s*(\{.*?\})\s*</script>", html, re.S)
    if not rm:
        raise LinkImportError("该抖音链接暂无法直接解析（可能为私密/已删除作品或触发平台验证，请改用本地视频上传）")

    try:
        router_data = json.loads(rm.group(1))
    except Exception as exc:
        raise LinkImportError("抖音页面数据格式异常，暂无法解析") from exc

    item: dict[str, Any] | None = None
    for v in (router_data.get("loaderData") or {}).values():
        if isinstance(v, dict) and isinstance(v.get("videoInfoRes"), dict):
            items = v["videoInfoRes"].get("item_list") or []
            if items and isinstance(items[0], dict):
                item = items[0]
                break

    if not item:
        raise LinkImportError("未在该抖音链接中找到可公开播放的视频内容（可能已下架或需登录查看）")

    title = (item.get("desc") or "").strip()
    author = ((item.get("author") or {}).get("nickname") or "").strip()

    # Photo/note post fallback: grab first HD image if no playable video
    video = item.get("video") or {}
    play_addr = video.get("play_addr") or {}
    url_list = [u for u in (play_addr.get("url_list") or []) if isinstance(u, str) and u.startswith("http")]

    if not url_list:
        images = item.get("images") or []
        if images and isinstance(images[0], dict):
            img_urls = images[0].get("url_list") or []
            if img_urls:
                slug = _sanitize_slug(title, "douyin_img")
                fname = f"up_dy_{uuid.uuid4().hex[:6]}_{slug}.jpg"
                out_path = ASSETS_DIR / fname
                size, _ = await _stream_download(client, img_urls[0], out_path, {"User-Agent": MOBILE_UA})
                return {
                    "kind": "image",
                    "filename": fname,
                    "file_path": out_path,
                    "size_bytes": size,
                    "title": title or "抖音图文素材",
                    "author": author,
                    "platform": "douyin",
                }
        raise LinkImportError("该抖音链接未包含可下载的视频流")

    # Prefer watermark-free play endpoint
    candidates = []
    for u in url_list:
        no_wm = u.replace("/playwm/", "/play/").replace("playwm", "play")
        if no_wm not in candidates:
            candidates.append(no_wm)
        if u not in candidates:
            candidates.append(u)

    slug = _sanitize_slug(title, "douyin_vid")
    fname = f"up_dy_{uuid.uuid4().hex[:6]}_{slug}.mp4"
    out_path = ASSETS_DIR / fname

    last_err = "无法拉取视频流"
    for cand_url in candidates[:4]:
        try:
            size, ct = await _stream_download(
                client,
                cand_url,
                out_path,
                {"User-Agent": MOBILE_UA, "Referer": "https://www.iesdouyin.com/"},
            )
            if size < 4096:
                out_path.unlink(missing_ok=True)
                last_err = "返回视频文件过小"
                continue
            head = out_path.read_bytes()[:32]
            if "html" in ct or head.lstrip().startswith(b"<"):
                out_path.unlink(missing_ok=True)
                last_err = "视频直链返回了网页而非 MP4"
                continue
            return {
                "kind": "video",
                "filename": fname,
                "file_path": out_path,
                "size_bytes": size,
                "title": title or "抖音爆款视频",
                "author": author,
                "platform": "douyin",
            }
        except Exception as exc:
            out_path.unlink(missing_ok=True)
            last_err = str(exc)

    raise LinkImportError(f"抖音视频下载失败：{last_err}")


async def import_media_from_url(raw_text: str) -> dict[str, Any]:
    """Import a video/image from a Douyin share text/link or a direct public HTTP(S) media URL."""
    ensure_dirs()
    url = extract_first_url(raw_text)
    _assert_public_http_url(url)
    host = urlparse(url).hostname or ""

    async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
        if _is_douyin_host(host):
            return await _resolve_douyin(client, url)

        # Generic direct video/image/audio URL import
        parsed = urlparse(url)
        orig_name = Path(parsed.path or "").name or "remote_media"
        ext = Path(orig_name).suffix.lower()
        tmp_name = f"up_url_{uuid.uuid4().hex[:8]}_{_sanitize_slug(Path(orig_name).stem, 'media')}{ext or '.bin'}"
        out_path = ASSETS_DIR / tmp_name
        size, ct = await _stream_download(client, url, out_path, {"User-Agent": MOBILE_UA})
        if "video/" in ct or ext in (".mp4", ".mov", ".webm"):
            kind = "video"
            final_ext = ext if ext in (".mp4", ".mov", ".webm") else ".mp4"
        elif "image/" in ct or ext in (".png", ".jpg", ".jpeg", ".webp"):
            kind = "image"
            final_ext = ext if ext in (".png", ".jpg", ".jpeg", ".webp") else ".jpg"
        elif "audio/" in ct or ext in (".mp3", ".m4a", ".wav", ".aac"):
            kind = "audio"
            final_ext = ext if ext in (".mp3", ".m4a", ".wav", ".aac") else ".m4a"
        else:
            out_path.unlink(missing_ok=True)
            raise LinkImportError("该链接不是直接的视频/图片链接（目前支持抖音分享口令或公开 MP4/图片直链）")

        if not out_path.name.endswith(final_ext):
            renamed = out_path.with_suffix(final_ext)
            out_path.rename(renamed)
            out_path = renamed
        return {
            "kind": kind,
            "filename": out_path.name,
            "file_path": out_path,
            "size_bytes": size,
            "title": Path(orig_name).stem or "链接导入素材",
            "author": "",
            "platform": "direct_url",
        }
