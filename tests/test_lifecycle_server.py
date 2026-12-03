import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from server import catalog, generation, store, verifier


def node(kind, props, **extra):
    return {"type": kind, "id": kind, "parent": "root", "props": props, **extra}


SET = {"op": "set", "target": "n", "value": 1}
WATCH = {"key": "n", "do": SET}
TIMER = {"id": "tick", "intervalMs": 50, "do": SET}
STATE = node("state", {"values": {"n": 0}})
COMPUTED = node("computed", {"items": [{"name": "double", "expr": "{{n * 2}}"}]})
CARD = node("card", {"title": "Count"})
LIFE = node("lifecycle", {
    "onMount": [SET, {"op": "openEntityDetail", "refId": "detail"}],
    "watches": [{"id": "observe", "keys": ["n", "double"], "debounceMs": 5000,
                 "maxPerSec": 10, "do": {"op": "toast", "text": "changed"}}],
    "timers": [{**TIMER, "when": "{{n > 0}}", "persist": "onPause"}],
})


def with_action(field, action):
    if field == "onMount":
        return {field: action}
    rule = WATCH if field == "watches" else TIMER
    return {field: [{**rule, "do": action}]}


class LifecycleTests(unittest.TestCase):
    def test_store_and_catalog(self):
        self.assertEqual(store.detect_protocol_version([LIFE]), 2)
        keys = store.state_key_sets([LIFE, STATE, COMPUTED, CARD])
        self.assertEqual(keys["writableKeys"], {"n"})
        self.assertEqual(keys["computedKeys"], {"double"})
        self.assertIn("lifecycle", catalog.GROUPS["dynamic"])
        self.assertIn("onMount", catalog.lookup("lifecycle"))

    def test_stream_accepts_only_first_root_declaration(self):
        duplicate = {**LIFE, "id": "duplicate"}
        late = {**LIFE, "id": "late"}
        nested = {**LIFE, "id": "nested", "parent": "card"}
        records = [STATE, COMPUTED, LIFE, duplicate, CARD, late, nested]
        packets = [{"type": "response.output_text.delta", "delta": store.encode(n) + "\n"}
                   for n in records]
        packets.append({"type": "response.completed"})
        stream = io.BytesIO(b"".join(b"data: " + json.dumps(p).encode() + b"\n\n" for p in packets))
        with tempfile.TemporaryDirectory() as folder, patch.object(store, "FILE", None):
            store.init(Path(folder) / "test.db")
            chat, mid, _ = store.start_turn(None, "count", "test", None)
            with patch.object(generation, "upstream", return_value=stream):
                generation.generate(chat, mid, threading.Event(), lambda *_: None,
                                    SimpleNamespace(model="fixture"), web_mode="off")
            saved = store.chat_detail(chat)["messages"][-1]
        self.assertEqual(saved["nodes"], [STATE, COMPUTED, LIFE, CARD])
        for records in ([CARD, late], [CARD, nested], [LIFE, duplicate], [dict(LIFE, parent="x")]):
            self.assertFalse(verifier.verify_nodes(records, node_cmd=None)["ok"])

    def test_rule_structure_and_bounds(self):
        invalid = [{"timers": [dict(TIMER, intervalMs=v)]}
                   for v in (49, 60001, float("inf"), float("nan"), True, "50")]
        invalid += [{"timers": [TIMER, TIMER]}, {"timers": [dict(TIMER, persist="forever")]},
                    {"timers": [dict(TIMER, id="constructor")]}, {"timers": [dict(TIMER, when=1)]},
                    {"timers": [dict(TIMER, id=f"t{i}") for i in range(9)]},
                    {"onMount": None}, {"watches": [WATCH] * 17}, {"watches": {}},
                    {"watches": [{"key": "n"}]}, {"watches": [{"do": SET}]},
                    {"watches": [dict(WATCH, keys=["constructor"])]}]
        for name, values in (("debounceMs", (-1, 5001, True)), ("maxPerSec", (0, 11, False))):
            invalid.extend({"watches": [dict(WATCH, **{name: v})]} for v in values)
        for props in invalid:
            with self.subTest(props=props):
                self.assertIsNotNone(generation.normalize_control("lifecycle", props, set()))
        for interval in (50, 100.5, 60000):
            self.assertIsNone(generation.normalize_control("lifecycle", {"timers": [dict(TIMER, intervalMs=interval)]}, set()))

    def test_automatic_permissions_in_every_branch(self):
        forbidden = [{"op": "send", "message": "hi"}, {"op": "copy", "text": "hi"},
                     {"op": "openUrl", "url": "https://example.com"}]
        for field in ("onMount", "watches", "timers"):
            for op in forbidden:
                for action in (op, {"op": "if", "test": False, "then": [op]},
                               {"op": "if", "test": True, "then": SET, "else": op}):
                    with self.subTest(field=field, action=action):
                        props = with_action(field, action)
                        self.assertIsNotNone(generation.normalize_control("lifecycle", props, set()))
                        report = verifier.verify_nodes([STATE, node("lifecycle", props)], node_cmd=None)
                        self.assertEqual(report["coverage"]["static"], "fail")

    def test_runtime_receives_no_automatic_handlers(self):
        props = {"onMount": {"op": "callTool", "tool": "unit_convert"}, "timers": [TIMER]}
        with patch.object(verifier, "_invoke_runtime", return_value=None) as runtime:
            report = verifier.verify_nodes([STATE, node("lifecycle", props), CARD])
        self.assertEqual(report["coverage"]["static"], "pass")
        payload = runtime.call_args.args[1]
        self.assertEqual(payload["nodes"][1], node("protocol", {"version": 2}, id="lifecycle"))
        self.assertEqual(payload["nodes"][2], CARD)

    def test_static_references(self):
        tool = {"op": "callTool", "tool": "unit_convert", "resultTarget": "n"}
        good = dict(LIFE["props"], onMount=tool)
        def verify(props):
            return verifier.verify_nodes([STATE, COMPUTED, node("lifecycle", props), CARD],
                                         allowed_tools=["unit_convert"])
        self.assertTrue(verify(good)["ok"])
        invalid = [{"watches": [dict(WATCH, key="unknown")]},
                   {"watches": [{"keys": ["n", "unknown"], "do": SET}]}]
        actions = [dict(SET, target="double"), {"op": "toggle", "target": "missing"},
                   {"op": "reset", "targets": ["double"]}, dict(tool, tool="unknown")]
        actions.extend(dict(tool, **{field: "double"}) for field in ("resultTarget", "statusTarget", "errorTarget"))
        invalid.extend(with_action("timers", {"op": "if", "test": True, "then": SET, "else": a})
                       for a in actions)
        for props in invalid:
            with self.subTest(props=props):
                self.assertEqual(verify(props)["coverage"]["static"], "fail")
