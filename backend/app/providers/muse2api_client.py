from __future__ import annotations

import asyncio
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx

from ..config import ASSETS_DIR, ensure_dirs


class Muse2ApiError(RuntimeError):
    pass


class Muse2ApiClient:
    """Async adapter for czg86389-hub/muse2api (supports both stock v1.6.20 and optional patched extensions)."""

    def __init__(self, base_url: str, api_key: str):
        self.base_url = (base_url or "http://127.0.0.1:18610").rstrip("/")
        self.api_key = (api_key or "").strip()

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        h = {"Accept": "application/json"}
        if self.api_key:
            h["Authorization"] = f"Bearer {self.api_key}"
        if extra:
            h.update(extra)
        return h

    async def _req(self, method: str, path: str, timeout: float = 30.0, **kwargs: Any) -> Any:
        url = f"{self.base_url}{path}"
        headers = self._headers(kwargs.pop("headers", None))
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.request(method, url, headers=headers, **kwargs)
        if resp.status_code >= 400:
            detail = resp.text[:300]
            try:
                j = resp.json()
                detail = j.get("detail") or j.get("error") or detail
            except Exception:
                pass
            raise Muse2ApiError(f"muse2api {resp.status_code}: {detail}")
        if resp.headers.get("content-type", "").startswith("application/json"):
            return resp.json()
        return resp.content

    # ---------------- Admin / Multi-Account Pool ----------------
    async def health(self) -> dict[str, Any]:
        return await self._req("GET", "/healthz", timeout=5.0)

    async def admin_status(self) -> dict[str, Any]:
        return await self._req("GET", "/admin/status", timeout=10.0)

    async def list_accounts(self) -> dict[str, Any]:
        return await self._req("GET", "/admin/accounts", timeout=10.0)

    async def add_account(
        self,
        label: str | None = None,
        cookie_header: str | None = None,
        batch: str | None = None,
        proxy_server: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if label:
            payload["label"] = label
        if cookie_header:
            payload["cookie_header"] = cookie_header
        if batch:
            payload["batch"] = batch
        if proxy_server:
            payload["proxy"] = {"server": proxy_server}
        return await self._req("POST", "/admin/accounts", json=payload, timeout=20.0)

    async def patch_account(
        self, aid: str, label: str | None = None, enabled: bool | None = None, proxy_server: str | None = None
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if label is not None:
            payload["label"] = label
        if enabled is not None:
            payload["enabled"] = enabled
        if proxy_server is not None:
            payload["proxy"] = {"server": proxy_server} if proxy_server else None
        return await self._req("PATCH", f"/admin/accounts/{aid}", json=payload, timeout=15.0)

    async def delete_account(self, aid: str) -> dict[str, Any]:
        return await self._req("DELETE", f"/admin/accounts/{aid}", timeout=15.0)

    async def account_action(self, aid: str, action: str) -> dict[str, Any]:
        route_map = {
            "test": f"/admin/accounts/{aid}/test",
            "quota": f"/admin/accounts/{aid}/quota",
            "keepalive": f"/admin/accounts/{aid}/keepalive",
            "clear-cooldown": f"/admin/accounts/{aid}/clear-cooldown",
            "proxy-test": f"/admin/accounts/{aid}/proxy/test",
        }
        path = route_map.get(action)
        if not path:
            raise Muse2ApiError(f"不支持的账号操作: {action}")
        return await self._req("POST", path, timeout=90.0)

    async def keepalive_all(self) -> dict[str, Any]:
        return await self._req("POST", "/admin/accounts/keepalive", timeout=90.0)

    async def cancel_task(self, task_id: str) -> bool:
        """Calls optional patched cancel route if available; gracefully no-ops on stock muse2api."""
        try:
            await self._req("POST", f"/v1/tasks/{task_id}/cancel", timeout=5.0)
            return True
        except Exception:
            return False

    # ---------------- Generation APIs ----------------
    async def chat_completion(
        self,
        prompt: str,
        model: str = "muse-spark",
        ref_data_urls: list[str] | None = None,
        account_id: str | None = None,
    ) -> str:
        content: Any = prompt
        if ref_data_urls:
            parts: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
            for url in ref_data_urls:
                parts.append({"type": "image_url", "image_url": {"url": url}})
            content = parts
        payload: dict[str, Any] = {
            "model": model if model and model != "auto" else "muse-spark",
            "messages": [{"role": "user", "content": content}],
            "stream": False,
        }
        if account_id and account_id != "auto":
            payload["account_id"] = account_id
        data = await self._req("POST", "/v1/chat/completions", json=payload, timeout=310.0)
        choices = data.get("choices") or []
        if not choices:
            raise Muse2ApiError("muse2api 对话返回空 choices")
        return choices[0].get("message", {}).get("content", "")

    async def generate_image_async(
        self,
        prompt: str,
        aspect_ratio: str = "9:16",
        ref_data_urls: list[str] | None = None,
        model: str = "muse-image-2.0",
        account_id: str | None = None,
        cancel_event: asyncio.Event | None = None,
        on_poll: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ) -> tuple[str, Path, int, str | None]:
        """Submit async image task (HTTP 202), poll until completed, and download image locally."""
        ensure_dirs()
        idem_key = f"mc_img_{uuid.uuid4().hex[:14]}"
        payload: dict[str, Any] = {
            "prompt": prompt,
            "model": model if model and model != "auto" else "muse-image-2.0",
            "aspect_ratio": aspect_ratio,
            "response_format": "url",
        }
        if ref_data_urls:
            payload["images"] = [{"url": u} for u in ref_data_urls]
        if account_id and account_id != "auto":
            payload["account_id"] = account_id

        created = await self._req(
            "POST",
            "/v1/images/tasks",
            json=payload,
            headers={"Idempotency-Key": idem_key},
            timeout=60.0,
        )
        tid = created.get("id") or created.get("task_id")
        if not tid:
            raise Muse2ApiError("未返回图片任务 ID")

        while True:
            if cancel_event and cancel_event.is_set():
                await self.cancel_task(tid)
                raise asyncio.CancelledError()
            task = await self._req("GET", f"/v1/images/tasks/{tid}", timeout=20.0)
            if on_poll:
                await on_poll(task)
            status = task.get("status")
            if status in ("completed", "succeeded"):
                img_url = task.get("url") or (task.get("result") or {}).get("url")
                if not img_url and task.get("data"):
                    img_url = task["data"][0].get("url")
                if not img_url:
                    raise Muse2ApiError("图片任务已完成但缺少结果地址")
                fname, local_path, size = await self._download_media(img_url, default_ext=".webp", prefix="muse_img")
                return fname, local_path, size, task.get("account")
            if status == "failed":
                raise Muse2ApiError(task.get("error") or "图片生成失败")
            await asyncio.sleep(2.5)

    async def generate_video_async(
        self,
        prompt: str,
        duration: int = 10,
        aspect_ratio: str = "9:16",
        video_mode: str = "auto",
        ref_data_urls: list[str] | None = None,
        ref_video_data_urls: list[str] | None = None,
        ref_audio_data_urls: list[str] | None = None,
        model: str = "muse-video-2.0",
        account_id: str | None = None,
        cancel_event: asyncio.Event | None = None,
        on_poll: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ) -> tuple[str, Path, int, str | None]:
        """Submit async video task (supporting @Video1 + @Image1 + @Audio1), poll until completed, download MP4."""
        ensure_dirs()
        payload: dict[str, Any] = {
            "prompt": prompt,
            "model": model if model and model != "auto" else "muse-video-2.0",
            "duration": max(4, min(30, duration)),
            "aspect_ratio": aspect_ratio,
        }
        if video_mode in ("edit", "extend"):
            payload["video_mode"] = video_mode
        if ref_data_urls:
            payload["images"] = [{"url": u} for u in ref_data_urls]
        if ref_video_data_urls:
            payload["videos"] = [{"url": u} for u in ref_video_data_urls]
        if ref_audio_data_urls:
            payload["audios"] = [{"url": u} for u in ref_audio_data_urls]
        if account_id and account_id != "auto":
            payload["account_id"] = account_id

        created = await self._req("POST", "/v1/videos", json=payload, timeout=60.0)
        tid = created.get("id") or created.get("task_id")
        if not tid:
            raise Muse2ApiError("未返回视频任务 ID")

        while True:
            if cancel_event and cancel_event.is_set():
                await self.cancel_task(tid)
                raise asyncio.CancelledError()
            task = await self._req("GET", f"/v1/videos/{tid}", timeout=20.0)
            if on_poll:
                await on_poll(task)
            status = task.get("status")
            if status in ("completed", "succeeded"):
                content_url = f"{self.base_url}/v1/videos/{tid}/content"
                fname, local_path, size = await self._download_media(
                    content_url, default_ext=".mp4", prefix="muse_vid", authed=True
                )
                return fname, local_path, size, task.get("account")
            if status == "failed":
                raise Muse2ApiError(task.get("error") or "视频生成失败")
            await asyncio.sleep(3.0)

    async def _download_media(
        self, url: str, default_ext: str, prefix: str, authed: bool = False
    ) -> tuple[str, Path, int]:
        full_url = url if url.startswith("http") else f"{self.base_url}{url}"
        headers = self._headers() if authed else {}
        async with httpx.AsyncClient(timeout=180.0, follow_redirects=True) as client:
            resp = await client.get(full_url, headers=headers)
        if resp.status_code >= 400:
            raise Muse2ApiError(f"下载媒体失败 ({resp.status_code})")
        ext = Path(full_url.split("?", 1)[0]).suffix
        if not ext or len(ext) > 6:
            ext = default_ext
        filename = f"{prefix}_{uuid.uuid4().hex[:10]}{ext}"
        out_path = ASSETS_DIR / filename
        out_path.write_bytes(resp.content)
        return filename, out_path, len(resp.content)


async def openai_compat_chat(
    base_url: str,
    api_key: str,
    model: str,
    prompt: str,
    ref_data_urls: list[str] | None = None,
) -> str:
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    content: Any = prompt
    if ref_data_urls:
        parts: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
        for data_url in ref_data_urls:
            parts.append({"type": "image_url", "image_url": {"url": data_url}})
        content = parts
    payload: dict[str, Any] = {
        "model": model,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
    }
    # Xiaomi MiMo V2.6 models default to reasoning mode; disable thinking for fast, direct prompt/vision responses.
    if "xiaomimimo.com" in base_url.lower() or model.lower().startswith("mimo-"):
        payload["thinking"] = {"type": "disabled"}
    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(url, headers=headers, json=payload)
    if resp.status_code >= 400:
        raise Muse2ApiError(f"外部模型调用失败 ({resp.status_code}): {resp.text[:240]}")
    data = resp.json()
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    return msg.get("content") or msg.get("reasoning_content") or ""
