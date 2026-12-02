import io
import json
import tempfile
import threading
import unittest
from contextlib import ExitStack
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from serve import Handler
from server import catalog, generation, store
from server.preview import preview_record

GOLD = json.loads(
    (Path(__file__).parent / "fixtures/dsl-v2-golden.json").read_text(encoding="utf-8")
)
NODES = GOLD["nodes"]
API = SimpleNamespace(model="fixture")


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        folder = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.object(store, "FILE", None))
        store.init(Path(folder) / "test.db")
        self.chat, self.mid, _ = store.start_turn(None, "环境监控", "test", None)

    def receive(self, nodes, complete=True):
        raw = "\n".join(map(store.encode, nodes))
        packets = [{"type": "response.output_text.delta", "delta": raw}]
        if complete:
            packets.append({"type": "response.completed"})
        stream = b"".join(b"data: " + json.dumps(p).encode() + b"\n\n" for p in packets)
        with patch.object(generation, "upstream", return_value=io.BytesIO(stream)):
            generation.generate(
                self.chat,
                self.mid,
                threading.Event(),
                lambda *_: None,
                API,
                web_mode="off",
            )
        return store.chat_detail(self.chat)["messages"][-1]

    def test_golden(self):
        saved = self.receive(NODES)
        self.assertEqual(saved["nodes"], NODES)
        self.assertEqual((saved["protocolVersion"], saved["status"]), (2, "done"))
        self.assertNotIn("{{", saved["fallback"])
        self.assertNotIn("超出阈值", saved["fallback"])
        self.assertFalse(any(e["kind"] == "diagnostic" for e in saved["events"]))

    def test_meta_and_conditional_normalization(self):
        state = NODES[1]
        card = NODES[3]
        nodes = [
            state,
            dict(card, parent=state["id"]),
            card,
            dict(state, id="late"),
            dict(card, id="orphan", parent="late"),
            dict(card, id="condition", props={"when": False}),
        ]
        saved = self.receive(nodes)
        self.assertEqual(
            [n["id"] for n in saved["nodes"]], [state["id"], card["id"], "condition"]
        )
        self.assertEqual(
            saved["nodes"][-1], dict(card, id="condition", props={}, when=False)
        )
        errors = [e for e in saved["events"] if e["kind"] == "diagnostic"]
        self.assertEqual([e["nodeId"] for e in errors], [card["id"], "late", "orphan"])

    def test_declaration_normalization_and_errors(self):
        def root(ident, kind, props):
            return {"id": ident, "type": kind, "parent": "root", "props": props}

        saved = self.receive(
            [
                root("s", "state", {"name": "answer", "initial": 42}),
                root("invalid", "state", {"values": {"pi": 3}}),
                root(
                    "derived",
                    "computed",
                    {"values": {"first": "{{answer}}", "second": "{{first}}"}},
                ),
                root("collision", "computed", {"values": {"answer": "{{0}}"}}),
                root("duplicate", "computed", {"values": {"first": "{{0}}"}}),
                root("loop", "each", {"in": "{{answer}}", "as": "item"}),
                root("card", "card", {}),
            ]
        )
        self.assertEqual([n["id"] for n in saved["nodes"]], ["s", "derived", "card"])
        self.assertEqual(
            saved["nodes"][1]["props"]["items"],
            [
                {"name": "first", "expr": "{{answer}}"},
                {"name": "second", "expr": "{{first}}"},
            ],
        )
        errors = [e for e in saved["events"] if e["kind"] == "diagnostic"]
        self.assertEqual(
            [e["nodeId"] for e in errors], ["invalid", "collision", "duplicate", "loop"]
        )

    def test_meta_only(self):
        self.assertEqual(self.receive(NODES[:2])["status"], "error")
        self.assertEqual(
            self.receive(NODES[:2], complete=False)["status"], "interrupted"
        )

    def test_every_cut_in_loop_record(self):
        loop = next(n for n in NODES if n["type"] == "each")
        raw = store.encode(loop)
        base = {"id": loop["parent"], "parent": "root", "type": "stack", "props": {}}
        for cut in range(len(raw) + 1):
            records = generation.Records().feed(store.encode(base) + "\n" + raw[:cut])
            with (
                patch.object(
                    generation,
                    "model_records",
                    return_value=(("item", n) for n in records),
                ),
                patch.object(store, "save_reply") as save,
            ):
                generation.generate(
                    self.chat, self.mid, threading.Event(), lambda *_: None, API
                )
            self.assertEqual(
                save.call_args.args[2], [base, loop] if cut == len(raw) else [base]
            )
            self.assertEqual(save.call_args.args[4], "interrupted")

    def test_blocked_previews(self):
        for field in ('"when":true,', '"on":{},'):
            self.assertIsNone(
                preview_record('{"type":"text","props":{' + field + '"text":"hello')
            )
        for kind in ("protocol", "state", "computed", "group", "each"):
            self.assertIsNone(
                preview_record('{"type":"' + kind + '","props":{"text":"hello')
            )
        loop = dict(next(n for n in NODES if n["type"] == "each"), parent="root")
        child = dict(NODES[3], parent=loop["id"])
        preview = {
            "type": "text",
            "id": "line",
            "parent": child["id"],
            "props": {"text": "hi"},
        }
        events = []
        with patch.object(
            generation,
            "model_records",
            return_value=[("item", loop), ("item", child), ("preview", preview)],
        ):
            generation.generate(
                self.chat,
                self.mid,
                threading.Event(),
                lambda k, d: events.append(k),
                API,
            )
        self.assertNotIn("preview", events)

    def test_budget_retains_template_and_actions(self):
        self.receive(NODES)
        store.change_state(
            self.mid,
            {"sensors": [{"id": str(i), "note": "文" * 150} for i in range(200)]},
        )
        _, follow, _ = store.start_turn(self.chat, "调整阈值", "next", None)
        turns, _ = generation.context_for(self.chat, follow)
        view = turns[-2]["content"].split("Previous UI and saved values: ")[1]
        fields = json.loads(view)
        self.assertLessEqual(len(view), 9500)
        self.assertTrue(fields["truncated"])
        sensors = fields["state"]["sensors"]
        self.assertEqual((sensors["count"], len(sensors["sample"])), (200, 3))
        nodes = {n["id"]: n for n in fields["nodes"]}
        self.assertEqual(nodes["sensor_loop"]["each"]["source"], "sensors")
        self.assertEqual(nodes["sensor_card"]["parent"], "sensor_loop")
        self.assertEqual(nodes["sensor_slider"]["on"]["change"][0]["target"], "sensors")
        self.assertEqual(fields["computed"], GOLD["expectations"]["computedKeys"])

    def test_schema_and_actions(self):
        self.assertTrue(
            all(
                catalog.SCHEMA[n].get("legacy")
                for n in catalog.COMPONENTS.keys() - catalog.FOCUSED.keys()
            )
        )
        self.assertIn("dynamic", catalog.initial_names("监控筛选"))
        self.assertNotIn("byId", catalog.instructions([]))
        button = {"id": "bad", "type": "button", "parent": "root", "props": {}}
        for action in (
            {"op": "openUrl", "url": "javascript:noop"},
            {"op": "script"},
            {"op": "update"},
        ):
            saved = self.receive([dict(button, props={"on": {"click": action}})])
            self.assertEqual(saved["nodes"], [])
            self.assertEqual(saved["status"], "error")

    def test_http_transaction_validation(self):
        self.receive(NODES)
        http = self.stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(http.shutdown)

        def request(changes):
            client = HTTPConnection(*http.server_address, timeout=5)
            try:
                client.request(
                    "PATCH",
                    "/api/messages/test/state",
                    store.encode({"changes": changes}).encode(),
                )
                response = client.getresponse()
                response.read()
                return response.status
            finally:
                client.close()

        def raw_state():
            with store.db() as c:
                return c.execute(
                    "SELECT state FROM messages WHERE id=?", (self.mid,)
                ).fetchone()[0]

        cases = GOLD["expectations"]["patchValidationCases"]
        for changes in cases["validV2"] + [{"sensors": ["文" * 3000] * 10}]:
            self.assertEqual(request(changes), 200)
            for key, val in changes.items():
                self.assertEqual(json.loads(raw_state())[key], val)
        invalid = cases["invalidV2"] + [
            {"sensors": [{"constructor": 1}]},
            {"threshold": 80, "sensors": [[[[[[[0]]]]]]]},
            {"sensors": [0] * 201},
        ]
        for changes in invalid:
            before = raw_state()
            self.assertEqual(request(changes), 400)
            self.assertEqual(raw_state(), before)
        # Each request fits the transport limit; their merged UTF-8 state exceeds it.
        self.assertEqual(request({"sensors": ["文" * 3000] * 14}), 200)
        before = raw_state()
        self.assertEqual(request({"draftName": "文" * 1000}), 400)
        self.assertEqual(raw_state(), before)
        timer = {"id": "clock", "type": "countdown", "props": {}, "parent": "root"}
        checklist = dict(
            timer, id="tasks", type="list", props={"editable": True, "bind": "items"}
        )
        for prefix in ([], NODES[:2]):
            store.save_reply(self.mid, "", prefix + [timer, checklist], [], "done")
            self.assertEqual(request({"clock": {"remainingMs": 50}}), 200)
            for changes in (
                {"clock": 1},
                {"items": {"remainingMs": 50}},
                {"clock": {"deadlineMs": True}},
            ):
                before = raw_state()
                self.assertEqual(request(changes), 400)
                self.assertEqual(raw_state(), before)

    def test_review_minors_events_budget_and_v2_preview(self):
        # Minor 1: non-interactive legacy components reject `on`, wired legacy controls allow `change`
        records = [
            NODES[0],
            NODES[1],
            {
                "id": "bad_callout",
                "parent": "root",
                "type": "callout",
                "props": {"text": "hi", "on": {"click": {"op": "toast", "text": "x"}}},
            },
            {
                "id": "ok_radio",
                "parent": "root",
                "type": "radio",
                "props": {
                    "label": "选",
                    "options": ["a", "b"],
                    "on": {"change": {"op": "set", "target": "filter", "value": "{{$value}}"}},
                },
            },
        ]
        msg = self.receive(records)
        accepted_ids = [n["id"] for n in msg["nodes"]]
        self.assertNotIn("bad_callout", accepted_ids)
        self.assertIn("ok_radio", accepted_ids)
        self.assertTrue(
            any(
                e.get("kind") == "diagnostic" and e.get("nodeId") == "bad_callout"
                for e in msg["events"]
            )
        )

        # Minor 2: summarize_v2 reserves state keys & computed names even with huge template
        big_nodes = list(NODES[:3]) + [
            {"id": f"c{i}", "parent": "root", "type": "text", "props": {"text": "x" * 20}}
            for i in range(120)
        ]
        summary = generation.summarize_v2(big_nodes, {"threshold": 70}, 900)
        self.assertIn("threshold", summary["state"])
        self.assertIn("sensors", summary["state"])
        self.assertIn("alertCount", summary["computed"])

        # Minor 3: v2 stream suppresses speculative partial text previews before record closes
        v2_stream = [
            ("item", NODES[0]),
            ("item", NODES[1]),
            ("preview", {"id": "late_when", "parent": "root", "type": "text", "props": {"text": "maybe hidden"}}),
            ("item", {"id": "late_when", "parent": "root", "type": "text", "when": "{{false}}", "props": {"text": "maybe hidden"}}),
            ("complete", None),
        ]
        ev = []
        with patch("server.generation.model_records", return_value=v2_stream):
            generation.generate(
                self.chat,
                self.mid,
                threading.Event(),
                lambda kind, data: ev.append((kind, data)),
                SimpleNamespace(model="fixture"),
            )
        self.assertFalse(any(k == "preview" for k, _ in ev))
