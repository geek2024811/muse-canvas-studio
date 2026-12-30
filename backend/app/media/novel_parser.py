from __future__ import annotations

import json
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Any

from ..config import ASSETS_DIR, ensure_dirs

# Common Chinese & English novel chapter heading patterns
_CHAPTER_RE = re.compile(
    r"^(?:"
    r"(?:第\s*[零〇一二三四五六七八九十百千万两0-9]{1,8}\s*[章回节卷集部](?:[\s：:.\-—·、][^\n]{0,60})?)"
    r"|(?:(?:序章|楔子|引子|前言|尾声|终章|番外|后记)(?:[\s：:.\-—·、][^\n]{0,50})?)"
    r"|(?:Chapter\s+\d+(?:[\s:.\-—][^\n]{0,60})?)"
    r")\s*$",
    re.IGNORECASE,
)
_MD_HEADING_RE = re.compile(r"^#{1,3}\s+(.{1,60})$")


def decode_text_bytes(raw: bytes) -> str:
    """Decode uploaded .txt/.md bytes cleanly across UTF-8, GB18030/GBK, UTF-16."""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "utf-16"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def extract_docx_text(raw: bytes) -> str:
    """Zero-dependency .docx text extractor via stdlib zipfile + XML."""
    try:
        with zipfile.ZipFile(BytesIO(raw)) as zf:
            xml_bytes = zf.read("word/document.xml")
    except Exception as exc:
        raise ValueError(f"无法读取 DOCX 文档：{exc}") from exc

    root = ET.fromstring(xml_bytes)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    lines: list[str] = []
    for p in root.findall(".//w:p", ns):
        texts = [t.text for t in p.findall(".//w:t", ns) if t.text]
        line = "".join(texts).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def split_novel_chapters(raw_text: str, fallback_chunk_chars: int = 2600) -> list[dict[str, Any]]:
    """Split novel text into structured chapters. Falls back to readable chunks if no headers exist."""
    text = (raw_text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return []

    lines = text.split("\n")
    hits: list[tuple[int, str]] = []
    for i, raw_line in enumerate(lines):
        line = raw_line.strip()
        if not line or len(line) > 72:
            continue
        if _CHAPTER_RE.match(line):
            hits.append((i, line))

    # Fallback 1: Markdown headings if no standard chapter headings matched
    if not hits:
        for i, raw_line in enumerate(lines):
            m = _MD_HEADING_RE.match(raw_line.strip())
            if m:
                hits.append((i, m.group(1).strip()))

    chapters: list[dict[str, Any]] = []
    if hits:
        # Optional preface text before the first matched chapter heading
        first_idx = hits[0][0]
        if first_idx > 0:
            preface = "\n".join(lines[:first_idx]).strip()
            if len(preface) >= 80:
                chapters.append(
                    {
                        "index": 1,
                        "title": "序言 / 开篇",
                        "content": preface,
                        "char_count": len(preface),
                    }
                )

        for pos, (line_idx, heading) in enumerate(hits):
            end_idx = hits[pos + 1][0] if pos + 1 < len(hits) else len(lines)
            body = "\n".join(lines[line_idx + 1 : end_idx]).strip()
            full_ch = f"{heading}\n\n{body}" if body else heading
            # Skip empty TOC stub lines (e.g. a table-of-contents block at the start of a txt file)
            if len(body) < 15 and len(hits) > 5:
                continue
            chapters.append(
                {
                    "index": len(chapters) + 1,
                    "title": heading,
                    "content": full_ch,
                    "char_count": len(full_ch),
                }
            )

    # Fallback 2: Split long unchaptered text into ~2600-char sections along paragraph boundaries
    if not chapters:
        paras = [p.strip() for p in re.split(r"\n+", text) if p.strip()]
        buf: list[str] = []
        buf_len = 0
        for p in paras:
            if buf and buf_len + len(p) > fallback_chunk_chars:
                chunk = "\n\n".join(buf)
                chapters.append(
                    {
                        "index": len(chapters) + 1,
                        "title": f"第 {len(chapters) + 1} 段（{chunk[:14].strip()}...）",
                        "content": chunk,
                        "char_count": len(chunk),
                    }
                )
                buf = [p]
                buf_len = len(p)
            else:
                buf.append(p)
                buf_len += len(p)
        if buf:
            chunk = "\n\n".join(buf)
            title = (
                "全文内容"
                if len(chapters) == 0
                else f"第 {len(chapters) + 1} 段（{chunk[:14].strip()}...）"
            )
            chapters.append(
                {
                    "index": len(chapters) + 1,
                    "title": title,
                    "content": chunk,
                    "char_count": len(chunk),
                }
            )

    return chapters


def save_parsed_novel(title: str, raw_text: str) -> dict[str, Any]:
    """Parse novel text into chapters, persist to disk outside SQLite, and return lightweight chapter index."""
    ensure_dirs()
    chapters = split_novel_chapters(raw_text)
    if not chapters:
        raise ValueError("文档内容为空，未能提取到有效文本")

    novel_id = f"novel_{uuid.uuid4().hex[:10]}"
    clean_title = (title or "未命名小说").strip()
    total_chars = sum(c["char_count"] for c in chapters)

    payload = {
        "novel_id": novel_id,
        "title": clean_title,
        "total_chars": total_chars,
        "chapter_count": len(chapters),
        "chapters": chapters,
    }
    out_path = ASSETS_DIR / f"{novel_id}.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    return {
        "novel_id": novel_id,
        "title": clean_title,
        "total_chars": total_chars,
        "chapter_count": len(chapters),
        "chapters": [
            {
                "index": c["index"],
                "title": c["title"],
                "char_count": c["char_count"],
                "preview": c["content"][:90].replace("\n", " "),
            }
            for c in chapters
        ],
        "first_chapter": chapters[0],
    }


def load_novel_chapter(novel_id: str, chapter_index: int) -> dict[str, Any]:
    if not re.fullmatch(r"novel_[a-f0-9]{10}", novel_id or ""):
        raise ValueError("无效的小说编号")
    path = ASSETS_DIR / f"{novel_id}.json"
    if not path.is_file():
        raise FileNotFoundError("小说缓存文件不存在，请重新上传导入")
    data = json.loads(path.read_text(encoding="utf-8"))
    chapters = data.get("chapters") or []
    target = next((c for c in chapters if int(c.get("index") or 0) == int(chapter_index)), None)
    if not target:
        raise IndexError(f"未找到第 {chapter_index} 章")
    return {
        "novel_id": novel_id,
        "novel_title": data.get("title") or "",
        "index": target["index"],
        "title": target["title"],
        "content": target["content"],
        "char_count": target["char_count"],
    }
