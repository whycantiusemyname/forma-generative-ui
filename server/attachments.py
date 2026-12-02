"""Validate uploaded bytes before storing or converting them to model inputs."""
import base64
import csv
import hashlib
import io
import json
import re
from collections import OrderedDict
from dataclasses import dataclass
from threading import Lock

IMAGE_LIMIT = 5 * 1024**2
TEXT_LIMIT = 2 * 1024**2
TEXT_KINDS = {"text/plain": "text", "text/markdown": "text",
              "text/csv": "table", "application/json": "json"}
SIGNATURES = {"image/png": (b"\x89PNG\r\n\x1a\n",), "image/jpeg": (b"\xff\xd8\xff",),
              "image/gif": (b"GIF87a", b"GIF89a")}


@dataclass(frozen=True)
class AttachmentRecord:
    id: str
    kind: str
    name: str
    mime: str
    size: int
    summary: str
    preview: object = None
    dataUrl: str | None = None


def parse_attachment(name, mime, data):
    if (not isinstance(name, str) or not name.strip() or len(name) > 255
            or re.search(r'[\\/:\x00-\x1f\x7f\ud800-\udfff]', name) or name in {".", ".."}):
        raise ValueError("Invalid attachment name")
    if mime not in (*SIGNATURES, "image/webp", *TEXT_KINDS):
        raise ValueError("Unsupported attachment MIME")
    kind = TEXT_KINDS.get(mime, "image")
    if not isinstance(data, bytes) or len(data) > (IMAGE_LIMIT if kind == "image" else TEXT_LIMIT):
        raise ValueError("Invalid attachment payload or size")
    digest = hashlib.sha256(name.encode() + b"\0" + mime.encode() + b"\0" + data).hexdigest()
    fields = digest, kind, name, mime, len(data)
    if kind == "image":
        valid = (data[:4] == b"RIFF" and data[8:12] == b"WEBP" if mime == "image/webp"
                 else data.startswith(SIGNATURES[mime]))
        if not valid:
            raise ValueError("Image signature does not match MIME")
        url = f"data:{mime};base64," + base64.b64encode(data).decode("ascii")
        return AttachmentRecord(*fields, f"{mime}, {len(data)} bytes", dataUrl=url)
    content = data.decode("utf-8-sig")
    preview = content
    summary = f"{len(content)} characters"
    if kind == "table":
        reader = csv.reader(io.StringIO(content, newline=""), strict=True)
        try:
            header = next(reader, [])
            rows = []
            count = 0
            for count, row in enumerate(reader, 1):
                if count <= 50:
                    rows.append(row)
        except csv.Error as exc:
            raise ValueError("Invalid CSV") from exc
        preview = {"header": header, "rows": rows}
        summary = f"{len(header)} columns, {count} rows"
    elif kind == "json":
        try:
            obj = json.loads(content)
            preview = json.dumps(obj, ensure_ascii=False, allow_nan=False)
            preview.encode("utf-8")  # Reject unpaired surrogates in escaped JSON.
        except RecursionError as exc:
            raise ValueError("JSON nesting too deep") from exc
        if isinstance(obj, dict):
            summary = f"object, {len(obj)} keys"
        elif isinstance(obj, list):
            summary = f"array, {len(obj)} items"
        else:
            summary = "JSON scalar"
    return AttachmentRecord(*fields, summary, preview=preview)


class AttachmentCache:
    """Session-owned, in-memory FIFO cache. clear() releases session records."""
    def __init__(self, max_records=16):
        if max_records < 1:
            raise ValueError("max_records must be positive")
        self._limit = max_records
        self._records = OrderedDict()
        self._lock = Lock()

    def put(self, name, mime, data):
        record = parse_attachment(name, mime, data)
        with self._lock:
            self._records[record.id] = record
            if len(self._records) > self._limit:
                self._records.popitem(last=False)
        return record

    def get(self, attachment_id):
        with self._lock:
            return self._records[attachment_id]

    def clear(self):
        with self._lock:
            self._records.clear()


def to_model_parts(records, provider):
    """Encode records produced by parse_attachment as user message parts."""
    if provider not in {"openai", "deepseek", "ollama", "anthropic", "gemini"}:
        raise ValueError("Unsupported provider")
    parts = []
    for record in records:
        if record.kind != "image":
            preview = record.preview
            if record.kind == "table":
                preview = json.dumps(preview, ensure_ascii=False)
            part = {"text": f"{record.name} ({record.summary})\n{preview}"}
            if provider != "gemini":
                part["type"] = "input_text" if provider in {"openai", "deepseek"} else "text"
        elif provider == "anthropic":
            part = {"type": "image", "source": {"type": "base64", "media_type": record.mime,
                                                "data": record.dataUrl.split(",", 1)[1]}}
        elif provider == "gemini":
            part = {"inlineData": {"mimeType": record.mime, "data": record.dataUrl.split(",", 1)[1]}}
        elif provider == "ollama":
            part = {"type": "image_url", "image_url": {"url": record.dataUrl}}
        else:
            part = {"type": "input_image", "image_url": record.dataUrl}
        parts.append(part)
    return parts
