import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from server import catalog, generation, store


class DynamicContract(unittest.TestCase):
    def test_few_shot_routing(self):
        dynamic = catalog.instructions(catalog.initial_names("动态列表表单"))
        for prompt in ("解释光合作用", "Summarize this information"):
            self.assertNotIn(
                catalog.DYNAMIC, catalog.instructions(catalog.initial_names(prompt))
            )
        self.assertIn(catalog.DYNAMIC, dynamic)
        nodes = [
            json.loads(line)
            for line in catalog.DYNAMIC.splitlines()
            if line.startswith("{")
        ]
        self.assertEqual(
            [n["type"] for n in nodes],
            ["protocol", "state", "computed", "toggle", "each", "input", "button"],
        )
        self.assertEqual(nodes[4]["when"], "{{edit}}")
        self.assertEqual(nodes[4]["props"]["source"], "rows")
        for node in nodes[-2:]:
            self.assertEqual(node["parent"], nodes[4]["id"])
            (action,) = node["props"]["on"].values()
            self.assertEqual(action["byId"], nodes[4]["props"]["key"])
            self.assertTrue(generation.valid_actions(action, [0]))

    def test_component_schemas_and_events(self):
        names = (
            "radio radio-group date date-picker segmented-control stepper color rating "
            "tabs tab details callout quote markdown code math flashcard quiz plot "
            "plot-surface swipe-stack"
        ).split()
        for name in names:
            with self.subTest(name=name):
                schema = catalog.FOCUSED[name]
                self.assertEqual(
                    catalog.COMPONENTS[name], catalog.signature(name, schema)
                )
                self.assertTrue(schema["props"])
        action = {"op": "toast", "text": "ok"}
        for name in ("flashcard", "plot-surface"):
            self.assertIsNone(
                generation.normalize_control(name, {"on": {"change": action}}, set())
            )
        for name in ("callout", "quote", "markdown", "code", "math"):
            self.assertEqual(catalog.FOCUSED[name]["events"], [])
            self.assertEqual(
                generation.normalize_control(name, {"on": {"click": action}}, set()),
                "on",
            )

    def test_exactly_one_safe_selector(self):
        for op in ("update", "remove"):
            base = {"op": op, "target": "rows"}
            if op == "update":
                base["patch"] = {"active": False}
            for selector in ({"byId": "{{r.id}}"}, {"where": "r => r.active"}):
                self.assertTrue(generation.valid_actions({**base, **selector}, [0]))
            for selector in (
                {},
                {"where": "true", "byId": 1},
                {"where": "  "},
                {"where": 1},
                {"where": "r => r.constructor"},
            ):
                self.assertFalse(generation.valid_actions({**base, **selector}, [0]))


class Repair(unittest.TestCase):
    bad = {"id": "bad", "parent": "missing", "type": "text"}
    meta = {
        "id": "s",
        "parent": "root",
        "type": "state",
        "props": {"values": {"edit": False}},
    }

    def run_turn(self, first, second=None, cancel_on_diagnostic=False, complete=True):
        with tempfile.TemporaryDirectory() as folder, patch.object(store, "FILE", None):
            store.init(Path(folder) / "test.db")
            chat, mid, _ = store.start_turn(None, "form", "fixture", None)
            streams = []
            for nodes in [first] + ([second] if second is not None else []):
                packets = [
                    {
                        "type": "response.output_text.delta",
                        "delta": "\n".join(map(store.encode, nodes)),
                    }
                ]
                if complete:
                    packets.append({"type": "response.completed"})
                streams.append(
                    io.BytesIO(
                        b"".join(
                            b"data: " + json.dumps(packet).encode() + b"\n\n"
                            for packet in packets
                        )
                    )
                )
            cancel = threading.Event()

            def emit(kind, data):
                if kind == "diagnostic" and cancel_on_diagnostic:
                    cancel.set()

            with patch.object(generation, "upstream", side_effect=streams) as upstream:
                generation.generate(
                    chat,
                    mid,
                    cancel,
                    emit,
                    SimpleNamespace(model="fixture"),
                    web_mode="off",
                )
            return store.chat_detail(chat)["messages"][-1], upstream.call_args_list

    def test_feedback_limit(self):
        issues = [
            dict(nodeId=str(i), field="parent", message="missing") for i in range(12)
        ]
        feedback = generation.build_repair_feedback(issues)
        self.assertEqual(json.loads(feedback.splitlines()[-1]), issues[:8])

    def test_repair_replaces_metadata(self):
        valid = {
            "id": "s",
            "parent": "root",
            "type": "protocol",
            "props": {"version": 2},
        }
        text = {
            "id": "view",
            "parent": "root",
            "type": "text",
            "props": {"text": "Ready"},
        }
        reply, calls = self.run_turn([self.meta, self.bad], [valid, text])
        self.assertEqual(
            (reply["status"], reply["error"], reply["nodes"]),
            ("done", "", [valid, text]),
        )
        self.assertEqual(len(calls), 2)
        turns = calls[1].args[2]
        self.assertEqual(turns[-2]["role"], "assistant")
        self.assertIn("bad", turns[-1]["content"])
        self.assertIn("parent", turns[-1]["content"])
        self.assertEqual(sum(e["kind"] == "repair" for e in reply["events"]), 1)

    def test_failed_repair_stops(self):
        reply, calls = self.run_turn([self.bad], [self.bad])
        self.assertEqual((reply["status"], len(calls)), ("error", 2))

    def test_no_retry_after_cancel_or_disconnect(self):
        for options, status in (
            ({"cancel_on_diagnostic": True}, "stopped"),
            ({"complete": False}, "interrupted"),
        ):
            reply, calls = self.run_turn([self.bad], **options)
            self.assertEqual((reply["status"], len(calls)), (status, 1))

    def test_computed_t_allowed_and_meta_failure_triggers_repair(self):
        self.assertIsNone(
            generation.normalize_control(
                "computed", {"items": [{"name": "t", "expr": "{{2}}"}]}, set()
            )
        )
        bad_computed = {
            "id": "physics",
            "parent": "root",
            "type": "computed",
            "props": {"items": [{"name": "pi", "expr": "{{3}}"}]},
        }
        good_computed = {
            "id": "physics",
            "parent": "root",
            "type": "computed",
            "props": {"items": [{"name": "t", "expr": "{{3}}"}]},
        }
        view = {
            "id": "read",
            "parent": "root",
            "type": "text",
            "props": {"text": "{{t}}"},
        }
        reply, calls = self.run_turn([bad_computed, view], [good_computed, view])
        self.assertEqual(
            (reply["status"], reply["error"], len(calls)), ("done", "", 2)
        )
        self.assertEqual(reply["nodes"], [good_computed, view])
        self.assertIn("pi", calls[1].args[2][-1]["content"])
