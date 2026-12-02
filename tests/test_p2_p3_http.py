import base64
import io
import json
import tempfile
import threading
import unittest
from contextlib import ExitStack
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from serve import ATTACHMENTS, Handler
from server import generation, store
from server.config import APIConfig


class P2P3IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        ATTACHMENTS.clear()
        folder = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.object(store, "FILE", None))
        store.init(Path(folder) / "test.db")
        self.http = self.stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        self.http.api = APIConfig("openai", "gpt-6.2-sol", "https://api.openai.com/v1/responses", "")
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join)
        self.addCleanup(self.http.shutdown)

    def call(self, method, path, body=None):
        conn = HTTPConnection(*self.http.server_address, timeout=5)
        try:
            headers = {}
            payload = None
            if body is not None:
                payload = json.dumps(body).encode("utf-8")
                headers["Content-Type"] = "application/json"
            conn.request(method, path, payload, headers)
            res = conn.getresponse()
            return res.status, json.loads(res.read())
        finally:
            conn.close()

    def test_tools_http_endpoints(self):
        code, listing = self.call("GET", "/api/tools")
        self.assertEqual(code, 200)
        names = {t["function"]["name"] for t in listing["tools"]}
        self.assertTrue({"clock_convert", "unit_convert", "dataset_query"} <= names)

        code, res = self.call(
            "POST",
            "/api/tools/execute",
            {"tool": "unit_convert", "args": {"value": 100, "from": "C", "to": "F"}},
        )
        self.assertEqual(code, 200)
        self.assertTrue(res["ok"])
        self.assertAlmostEqual(res["data"]["value"], 212.0, places=4)

        code, missing = self.call("POST", "/api/tools/execute", {"tool": "nope", "args": {}})
        self.assertEqual(code, 404)
        self.assertEqual(missing["error"], "unknown_tool")

        code, bad = self.call("POST", "/api/tools/execute", {"tool": "unit_convert", "args": {"value": "bad"}})
        self.assertEqual(code, 400)
        self.assertEqual(bad["error"], "invalid_arguments")

    def test_attachments_http_endpoint(self):
        csv_b64 = base64.b64encode(b"id,temp\ns1,42\ns2,75\n").decode("ascii")
        code, rec = self.call(
            "POST",
            "/api/attachments",
            {"name": "sensors.csv", "mime": "text/csv", "base64": csv_b64},
        )
        self.assertEqual(code, 200)
        self.assertEqual(rec["kind"], "table")
        self.assertIn("2 rows", rec["summary"])

        # Fake PNG signature rejected with HTTP 400
        bad_png = base64.b64encode(b"<svg></svg>").decode("ascii")
        code, _ = self.call(
            "POST",
            "/api/attachments",
            {"name": "evil.png", "mime": "image/png", "base64": bad_png},
        )
        self.assertEqual(code, 400)

    def test_non_responses_provider_streams_through_generation(self):
        chat, mid, _ = store.start_turn(None, "hello", "anth-stream-test-0001", None)
        api = APIConfig("anthropic", "claude-sonnet-4-5", "https://api.anthropic.com/v1/messages", "sk-ant")
        line1 = json.dumps({"type": "intro", "text": "你好"}) + "\n"
        line2 = json.dumps({"id": "c1", "parent": "root", "type": "card", "props": {"title": "OK"}})
        sse = (
            b"event: message_start\ndata: "
            + json.dumps({"type": "message_start", "message": {"usage": {"input_tokens": 123}}}).encode()
            + b"\n\nevent: content_block_delta\ndata: "
            + json.dumps({"type": "content_block_delta", "delta": {"text": line1 + line2}}).encode()
            + b"\n\nevent: message_stop\ndata: "
            + json.dumps({"type": "message_stop"}).encode()
            + b"\n\n"
        )
        with patch.object(generation, "upstream", return_value=io.BytesIO(sse)):
            generation.generate(chat, mid, threading.Event(), lambda *_: None, api, web_mode="off")
        msg = store.chat_detail(chat)["messages"][-1]
        self.assertEqual(msg["status"], "done")
        self.assertEqual(msg["text"], "你好")
        self.assertEqual([n["id"] for n in msg["nodes"]], ["c1"])
        self.assertTrue(any(e.get("kind") == "usage" and e.get("tokens") == 123 for e in msg["events"]))

    def test_plot_surface_patch_persistence_v1_and_v2(self):
        # v1 plot-surface bind accepts valid {x, y} while keeping other v1 keys strict
        chat1, mid1, _ = store.start_turn(None, "plot v1", "plot-v1-test-00000001", None)
        v1_nodes = [
            {"id": "ps", "parent": "root", "type": "plot-surface", "props": {"title": "图", "bind": "point"}},
            {"id": "sl", "parent": "root", "type": "slider", "props": {"label": "s", "bind": "other"}},
        ]
        store.save_reply(mid1, "", v1_nodes, [], "done")
        code, body = self.call("PATCH", f"/api/messages/{mid1}/state", {"changes": {"point": {"x": 10, "y": 20}}})
        self.assertEqual(code, 200)
        self.assertEqual(body["state"]["point"], {"x": 10, "y": 20})
        # Out-of-bounds plot point and non-plot dict key remain rejected in v1
        for bad in ({"point": {"x": 120, "y": 20}}, {"other": {"x": 10, "y": 20}}):
            code, _ = self.call("PATCH", f"/api/messages/{mid1}/state", {"changes": bad})
            self.assertEqual(code, 400)

        # v2 plot-surface with bind + xBind + yBind + on.change persists full patch
        chat2, mid2, _ = store.start_turn(None, "plot v2", "plot-v2-test-00000002", None)
        v2_nodes = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "st", "parent": "root", "type": "state", "props": {"values": {"selected": {"x": 50, "y": 50}}}},
            {
                "id": "ps",
                "parent": "root",
                "type": "plot-surface",
                "props": {
                    "title": "图",
                    "bind": "point",
                    "xBind": "px",
                    "yBind": "py",
                    "on": {"change": {"op": "set", "target": "selected", "value": "{{$value}}"}},
                },
            },
        ]
        store.save_reply(mid2, "", v2_nodes, [], "done")
        full_patch = {"point": {"x": 10, "y": 20}, "px": 10, "py": 20, "selected": {"x": 10, "y": 20}}
        code, body = self.call("PATCH", f"/api/messages/{mid2}/state", {"changes": full_patch})
        self.assertEqual(code, 200)
        self.assertEqual(body["state"], full_patch)
        code, detail = self.call("GET", f"/api/chats/{chat2}")
        self.assertEqual(code, 200)
        self.assertEqual(detail["messages"][-1]["state"], full_patch)

    def test_multi_provider_second_turn_roles_and_attachments(self):
        from server.attachments import parse_attachment

        csv_rec = parse_attachment("data.csv", "text/csv", b"a,b\n1,2\n")
        specs = [
            (
                APIConfig("anthropic", "claude-sonnet-4-5", "https://api.anthropic.com/v1/messages", "sk-ant"),
                lambda text: (
                    b"event: content_block_delta\ndata: "
                    + json.dumps({"type": "content_block_delta", "delta": {"text": text}}).encode()
                    + b"\n\nevent: message_stop\ndata: {}\n\n"
                ),
                {"user", "assistant"},
                "messages",
            ),
            (
                APIConfig("gemini", "gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse", "sk-gem"),
                lambda text: (
                    b"data: "
                    + json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": "STOP"}]}).encode()
                    + b"\n\n"
                ),
                {"user", "model"},
                "contents",
            ),
            (
                APIConfig("ollama", "qwen2.5:14b", "http://127.0.0.1:11434/v1/chat/completions", ""),
                lambda text: (
                    b"data: "
                    + json.dumps({"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]}).encode()
                    + b"\n\n"
                ),
                {"system", "user", "assistant"},
                "messages",
            ),
        ]
        # 1) lookup follow-up + 2) repair follow-up
        for scenario, first_payload in [
            ("lookup", json.dumps({"type": "lookup", "names": ["dynamic"]})),
            ("repair", json.dumps({"id": "bad", "parent": "root", "type": "callout", "props": {"text": "x", "on": {"click": {"op": "toast", "text": "x"}}}})),
        ]:
            ok_payload = json.dumps({"id": "c1", "parent": "root", "type": "card", "props": {"title": "Fixed"}})
            for api, encode_sse, allowed_roles, msg_key in specs:
                with self.subTest(provider=api.provider, scenario=scenario):
                    chat, mid, _ = store.start_turn(
                        None, f"check {api.provider} {scenario}", f"{api.provider}-{scenario}-00000001", None
                    )
                    captured = []
                    streams = [io.BytesIO(encode_sse(first_payload)), io.BytesIO(encode_sse(ok_payload))]

                    def fake_urlopen(req, timeout=100):
                        captured.append(json.loads(req.data.decode("utf-8")))
                        return streams.pop(0)

                    with patch("urllib.request.urlopen", side_effect=fake_urlopen):
                        generation.generate(
                            chat, mid, threading.Event(), lambda *_: None, api, web_mode="off", attachments=[csv_rec]
                        )
                    self.assertEqual(len(captured), 2)
                    second_body = captured[1]
                    roles = {m["role"] for m in second_body[msg_key]}
                    self.assertTrue(roles <= allowed_roles, f"Unexpected roles for {api.provider}: {roles}")
                    self.assertNotIn("developer", roles)
                    # Original CSV attachment is still present on the 2nd turn request!
                    self.assertIn("data.csv", json.dumps(second_body, ensure_ascii=False))

    def test_forced_web_search_fails_fast_on_unsupported_providers(self):
        for api in (
            APIConfig("anthropic", "claude-sonnet-4-5", "https://api.anthropic.com/v1/messages", "sk-ant"),
            APIConfig("gemini", "gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse", "sk-gem"),
            APIConfig("ollama", "qwen2.5:14b", "http://127.0.0.1:11434/v1/chat/completions", ""),
        ):
            with self.subTest(provider=api.provider):
                chat, mid, _ = store.start_turn(None, "search now", f"web-fail-{api.provider}-000001", None)
                emitted = []
                with patch.object(generation, "upstream") as mock_up:
                    generation.generate(chat, mid, threading.Event(), lambda k, d: emitted.append((k, d)), api, web_mode="on")
                mock_up.assert_not_called()
                self.assertFalse(any(k in ("node", "intro", "preview") for k, _ in emitted))
                msg = store.chat_detail(chat)["messages"][-1]
                self.assertEqual(msg["status"], "error")
                self.assertIn("强制联网", msg["error"])
