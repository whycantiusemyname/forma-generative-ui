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
