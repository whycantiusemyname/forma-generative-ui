#!/usr/bin/env python3
import argparse
import base64
import binascii
import json
import mimetypes
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
from server import attachments, generation, store, tools
from server.store import valid_activity_state
from server.config import load_config
from server.examples import EXAMPLES

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
ACTIVE = {}
LOCK = threading.Lock()
LOCAL = {"localhost", "127.0.0.1", "::1"}
TOOLS = tools.ToolExecutor()
ATTACHMENTS = attachments.AttachmentCache()
HOST_CSP = (
    "default-src 'self'; script-src 'self'; worker-src 'self'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; "
    "font-src 'self'; connect-src 'self'; frame-src 'self'; "
    "object-src 'none'; base-uri 'none'; frame-ancestors 'self'"
)
SANDBOX_RUNNER_CSP = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: blob:; font-src data:; connect-src 'none'; "
    "media-src data: blob:; worker-src 'none'; frame-ancestors 'self'; "
    "form-action 'none'; base-uri 'none'"
)


class Handler(BaseHTTPRequestHandler):
    server_version = "Forma/1"

    def log_message(self, fmt, *args):
        pass

    def send_bytes(self, code, data, mime, cache="no-store", csp=HOST_CSP):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", csp)
        self.end_headers()
        self.wfile.write(data)

    def reply(self, value, code=200):
        self.send_bytes(
            code, store.encode(value).encode(), "application/json; charset=utf-8"
        )

    def trusted(self, write=False):
        try:
            host = self.headers.get("Host", "")
            ok = urlsplit("//" + host).hostname in LOCAL
            origin = self.headers.get("Origin")
            if write and origin and origin != "http://" + host:
                ok = False
        except ValueError:
            ok = False
        if not ok:
            self.reply({"error": "请从本机工作台访问。"}, 403)
        return ok

    def payload(self, max_bytes=64000):
        length = int(self.headers.get("Content-Length", "0"))
        if length < 0 or length > max_bytes:
            # Drain a bounded amount of unread request bytes so Windows TCP
            # does not send RST before the client reads the HTTP 400 response.
            if length > 0:
                remaining = min(length, 512 * 1024)
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 16384))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            self.close_connection = True
            raise ValueError("请求内容过长。")
        obj = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(obj, dict):
            raise ValueError("请求格式不正确。")
        return obj

    def do_GET(self):
        if not self.trusted():
            return
        path = unquote(urlsplit(self.path).path)
        if path == "/api/bootstrap":
            examples = [
                {
                    k: e[k]
                    for k in (
                        "key",
                        "title",
                        "category",
                        "description",
                        "icon",
                        "color",
                        "prompt",
                    )
                }
                for e in EXAMPLES.values()
            ]
            self.reply(
                {
                    "model": self.server.api.model,
                    "provider": self.server.api.provider,
                    "configured": bool(self.server.api.key),
                    "chats": store.list_chats(),
                    "examples": examples,
                    "components": list(generation.COMPONENTS),
                    "defaultId": "example-wave",
                }
            )
        elif path == "/api/tools":
            self.reply({"tools": TOOLS.registry.describe_for_model()})
        elif re.fullmatch(r"/api/chats/[\w-]+", path):
            chat_id = path.rsplit("/", 1)[1]
            item = store.chat_detail(chat_id)
            if item is None and chat_id.startswith("example-"):
                preset = chat_id[len("example-") :]
                if preset in EXAMPLES:
                    item = store.chat_detail(store.open_example(preset))
            self.reply(item or {"error": "对话不存在。"}, 200 if item else 404)
        elif path == "/sandbox/runner.html":
            runner = (PUBLIC / "sandbox-runner.html").resolve()
            if PUBLIC not in runner.parents or not runner.is_file():
                self.reply({"error": "未找到资源。"}, 404)
                return
            self.send_bytes(
                200,
                runner.read_bytes(),
                "text/html; charset=utf-8",
                "no-store",
                csp=SANDBOX_RUNNER_CSP,
            )
        elif path.startswith("/api/"):
            self.reply({"error": "未找到接口。"}, 404)
        else:
            file = (PUBLIC / (path.lstrip("/") or "index.html")).resolve()
            if PUBLIC not in file.parents or not file.is_file():
                self.reply({"error": "未找到资源。"}, 404)
                return
            mime = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            self.send_bytes(200, file.read_bytes(), mime, "no-cache")

    def do_POST(self):
        if not self.trusted(True):
            return
        path = urlsplit(self.path).path
        try:
            body = self.payload(7500000 if path == "/api/attachments" else 64000)
            if path == "/api/generate":
                self.chat(body)
            elif path == "/api/tools/execute":
                name = body.get("tool")
                args = body.get("args", {})
                confirmed = body.get("confirmed") is True
                result = TOOLS.execute(name, args, confirmed=confirmed)
                code = {
                    "unknown_tool": 404,
                    "invalid_arguments": 400,
                    "invalid_timeout": 400,
                    "permission_denied": 403,
                }.get(result.get("error"), 200)
                self.reply(result, code)
            elif path == "/api/attachments":
                raw_b64 = body.get("base64")
                if not isinstance(raw_b64, str):
                    raise ValueError("缺少附件内容。")
                try:
                    raw = base64.b64decode(raw_b64, validate=True)
                except (binascii.Error, ValueError):
                    raise ValueError("附件 base64 编码无效。") from None
                rec = ATTACHMENTS.put(body.get("name"), body.get("mime"), raw)
                self.reply(
                    {
                        "id": rec.id,
                        "kind": rec.kind,
                        "name": rec.name,
                        "mime": rec.mime,
                        "size": rec.size,
                        "summary": rec.summary,
                    }
                )
            elif re.fullmatch(r"/api/examples/[a-z]+", path):
                key = path.rsplit("/", 1)[1]
                if key not in EXAMPLES:
                    raise KeyError(key)
                self.reply({"id": store.open_example(key)})
            elif re.fullmatch(r"/api/messages/[\w-]+/stop", path):
                mid = path.split("/")[3]
                with LOCK:
                    event = ACTIVE.get(mid)
                    if event:
                        event.set()
                self.reply({"requested": bool(event)})
            else:
                self.reply({"error": "未找到接口。"}, 404)
        except (ValueError, TypeError) as exc:
            self.reply({"error": str(exc)[:220]}, 400)
        except KeyError:
            self.reply({"error": "找不到这一项。"}, 404)

    def do_PATCH(self):
        if not self.trusted(True):
            return
        path = urlsplit(self.path).path
        if not re.fullmatch(r"/api/messages/[\w-]+/state", path):
            return self.reply({"error": "未找到接口。"}, 404)
        try:
            body = self.payload(128256)
            changes = body.get("changes")
            expected_revision = body.get("revision")
            self.reply(
                {
                    "state": store.change_state(
                        path.split("/")[3], changes, expected_revision=expected_revision
                    )
                }
            )
        except store.StaleRevisionError as exc:
            self.reply(
                {
                    "error": str(exc),
                    "code": "stale_revision",
                    "revision": exc.current_revision,
                },
                409,
            )
        except (ValueError, TypeError, OverflowError, RecursionError) as exc:
            self.reply({"error": str(exc)[:180]}, 400)
        except KeyError:
            self.reply({"error": "找不到回答。"}, 404)

    def chat(self, body):
        effort = body.get("effort", "low")
        if effort not in ("low", "medium", "high"):
            raise ValueError("推理强度不正确。")
        web_mode = body.get("webSearch", "auto")
        if web_mode not in ("auto", "on", "off"):
            raise ValueError("联网搜索模式不正确。")
        prompt = body.get("prompt", "")
        chat = body.get("chatId")
        retry = body.get("retry")
        rid = body.get("requestId", "")
        if not isinstance(rid, str) or not re.fullmatch(r"[0-9a-f-]{20,40}", rid):
            raise ValueError("请求标识不正确。")
        if (chat is not None and not isinstance(chat, str)) or (
            retry is not None and not isinstance(retry, str)
        ):
            raise ValueError("对话标识不正确。")
        if (
            not isinstance(prompt, str)
            or len(prompt) > 5000
            or (not retry and not prompt.strip())
        ):
            raise ValueError("请输入 1 至 5000 个字符。")
        attachment_ids = body.get("attachmentIds") or []
        if (
            not isinstance(attachment_ids, list)
            or len(attachment_ids) > 4
            or any(not isinstance(aid, str) for aid in attachment_ids)
        ):
            raise ValueError("附件参数不正确。")
        attached = [ATTACHMENTS.get(aid) for aid in attachment_ids]
        with LOCK:
            try:
                chat, mid, replay = store.start_turn(chat, prompt.strip(), rid, retry)
            except ValueError as exc:
                self.reply({"error": str(exc)}, 409)
                return
            if not replay:
                stop = threading.Event()
                ACTIVE[mid] = stop
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        connected = True

        def emit(kind, value):
            nonlocal connected
            if not connected:
                return
            try:
                self.wfile.write(
                    (
                        "event: " + kind + "\ndata: " + store.encode(value) + "\n\n"
                    ).encode()
                )
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                connected = False

        try:
            emit(
                "start",
                {
                    "chatId": chat,
                    "messageId": mid,
                    "revision": store.get_revision(mid),
                    "model": self.server.api.model,
                    "replay": replay,
                },
            )
            if replay:
                emit("restore", {"chatId": chat})
            else:
                generation.generate(
                    chat, mid, stop, emit, self.server.api, effort, web_mode,
                    attachments=attached or None,
                )
        finally:
            if not replay:
                with LOCK:
                    ACTIVE.pop(mid, None)


def main():
    parser = argparse.ArgumentParser(description="Forma local generative UI workbench")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-dir", type=Path, default=ROOT / ".data")
    args = parser.parse_args()
    try:
        api = load_config(ROOT / ".env")
    except (UnicodeError, OSError):
        parser.exit(2, "读取 .env 失败，请检查文件权限与 UTF-8 编码。\n")
    except ValueError as exc:
        parser.exit(2, str(exc) + "\n")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.api = api
    store.init(args.data_dir / "forma.sqlite3")
    print("Forma · http://127.0.0.1:%d" % server.server_port, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
