"""Black-box contract checks against a fresh SQLite database per test."""

import json
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

import serve
from server import generation, store
from server.config import APIConfig
from server.examples import EXAMPLES

GOLD = json.loads(
    (Path(__file__).parent / "fixtures/dsl-v2-golden.json").read_text("utf-8")
)
NODES = GOLD["nodes"]
API = APIConfig("openai", "fixture", "", "")


class IsolatedStore(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, store, "FILE", store.FILE)
        self.path = Path(tmp.name) / "test.sqlite3"
        store.init(self.path)


class History(IsolatedStore):
    def test_reopen_history(self):
        for key in ("wave", "sensors"):
            self.assertEqual(store.open_example(key), "example-" + key)
        store.init(self.path)
        for key, nodes in (("wave", EXAMPLES["wave"]["nodes"]), ("sensors", NODES)):
            reply = store.chat_detail("example-" + key)["messages"][-1]
            self.assertEqual(reply["nodes"], nodes)
            self.assertEqual(reply["status"], "example")


class Reception(IsolatedStore):
    def receive(self, records):
        chat, mid, _ = store.start_turn(None, "监控台", store.ident(), None)
        events = []
        with patch.object(generation, "model_records", return_value=iter(records)):
            generation.generate(
                chat,
                mid,
                threading.Event(),
                lambda kind, data: events.append((kind, data)),
                API,
            )
        return store.chat_detail(chat)["messages"][-1], events

    def test_complete_stream(self):
        reply, events = self.receive(
            [("item", n) for n in NODES] + [("complete", None)]
        )
        self.assertEqual(reply["status"], "done")
        self.assertEqual(
            [d["node"]["id"] for k, d in events if k == "node"],
            [n["id"] for n in NODES],
        )
        self.assertEqual(reply["nodes"], NODES)
        self.assertFalse(reply["error"])

    def test_each_interrupted_prefix(self):
        for cut in range(len(NODES) + 1):
            with self.subTest(committed=cut):
                records = [("item", n) for n in NODES[:cut]]
                if cut < len(NODES):
                    records.append(("preview", NODES[cut]))
                reply, _ = self.receive(records)
                self.assertEqual(reply["status"], "interrupted")
                self.assertEqual(
                    [n["id"] for n in reply["nodes"]], [n["id"] for n in NODES[:cut]]
                )
                self.assertEqual(reply["nodes"], NODES[:cut])

    def test_metadata_does_not_count_as_visible(self):
        records = [("item", n) for n in NODES[:3]]
        reply, _ = self.receive(records + [("complete", None)])
        self.assertEqual(reply["status"], "error")
        self.assertTrue(reply["error"])
        self.assertEqual(reply["nodes"], NODES[:3])


class Endpoints(IsolatedStore):
    def setUp(self):
        super().setUp()
        server = serve.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        server.api = API
        self.port = server.server_port
        thread = threading.Thread(
            target=server.serve_forever, kwargs={"poll_interval": 0.02}
        )
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

    def api(self, method, path, status=200, body=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(
                method,
                "/api/" + path,
                json.dumps(body) if body is not None else None,
                {"Content-Type": "application/json"},
            )
            response = conn.getresponse()
            data = json.load(response)
            self.assertEqual(response.status, status, (method, path, data))
            return data
        finally:
            conn.close()

    def reply(self, key):
        return self.api("GET", "chats/example-" + key)["messages"][-1]

    def test_bootstrap_open_and_get(self):
        keys = {e["key"] for e in self.api("GET", "bootstrap")["examples"]}
        self.assertTrue({"sensors", "wave"} <= keys)
        self.assertEqual(
            self.api("POST", "examples/sensors", body={})["id"], "example-sensors"
        )
        self.assertEqual(self.reply("sensors")["nodes"], NODES)

    def test_declared_changes_persist(self):
        reply = self.reply("sensors")
        path = "messages/" + reply["id"] + "/state"
        expected = dict(reply["state"])
        for patch_data in GOLD["expectations"]["patchValidationCases"]["validV2"]:
            expected.update(patch_data)
            self.api("PATCH", path, body={"changes": patch_data})
            self.assertEqual(self.reply("sensors")["state"], expected)

    def test_invalid_changes_rollback(self):
        reply = self.reply("sensors")
        path = "messages/" + reply["id"] + "/state"
        for case in GOLD["expectations"]["patchValidationCases"]["invalidV2"]:
            with self.subTest(keys=list(case)):
                before = self.reply("sensors")["state"]
                self.api("PATCH", path, 400, {"changes": {"threshold": 83, **case}})
                self.assertEqual(self.reply("sensors")["state"], before)

    def test_legacy_list_validation(self):
        reply = self.reply("observatory")
        self.api(
            "PATCH",
            "messages/" + reply["id"] + "/state",
            400,
            {"changes": {"checks": {"rows": [], "filter": "invalid"}}},
        )
        self.assertEqual(self.reply("observatory")["state"], reply["state"])
