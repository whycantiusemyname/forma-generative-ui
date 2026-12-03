import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from server import generation, sandbox_contract, store, verifier

GOLD = json.loads(
    (Path(__file__).parent / "fixtures/dsl-v2-golden.json").read_text(encoding="utf-8")
)
GOLDEN_NODES = GOLD["nodes"]


def make_sandbox_node(
    ident="sim",
    html="<div id='app'>Hello</div>",
    css="body { margin: 0; }",
    js="const x = 1 + 2;",
    bind="simState",
    capabilities=None,
    initial_state=None,
    extra_props=None,
):
    props = {
        "title": "Demo App",
        "html": html,
        "css": css,
        "js": js,
        "bind": bind,
        "capabilities": ["state", "resize"] if capabilities is None else capabilities,
    }
    if initial_state is not None:
        props["initialState"] = initial_state
    if extra_props:
        props.update(extra_props)
    return {"id": ident, "parent": "root", "type": "sandbox-app", "props": props}


class VerifierUnitTests(unittest.TestCase):
    def test_tier0_static_v1(self):
        nodes = [
            {"id": "c1", "parent": "root", "type": "card", "props": {"title": "Static"}},
            {"id": "t1", "parent": "c1", "type": "text", "props": {"text": "Plain text with literal {{ unclosed"}},
        ]
        report = verifier.verify_nodes(nodes, revision=3)
        self.assertTrue(report["ok"])
        self.assertEqual(report["tier"], 0)
        self.assertEqual(report["revision"], 3)
        self.assertFalse(report["hasDslDynamic"])
        self.assertFalse(report["hasSandbox"])
        self.assertEqual(report["sourceHashes"], {})
        self.assertEqual(
            report["coverage"],
            {
                "static": "pass",
                "defaultEval": "skipped",
                "scriptedChecks": "skipped",
                "sandboxCompile": "skipped",
                "browserCheck": "skipped",
            },
        )
        self.assertEqual(report["skipReasons"], ["static_v1", "browser_check_disabled"])
        self.assertEqual(report["blocking"], [])
        self.assertEqual(report["warnings"], [])
        self.assertGreaterEqual(report["durationMs"], 0)

    def test_tier1_pass_golden_and_literal_braces_in_user_data(self):
        report = verifier.verify_nodes(GOLDEN_NODES, revision=1)
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["tier"], 1)
        self.assertTrue(report["hasDslDynamic"])
        self.assertFalse(report["hasSandbox"])
        self.assertEqual(report["coverage"]["static"], "pass")
        self.assertEqual(report["coverage"]["defaultEval"], "pass")
        self.assertEqual(report["coverage"]["scriptedChecks"], "pass")
        self.assertEqual(report["coverage"]["sandboxCompile"], "skipped")
        self.assertEqual(report["coverage"]["browserCheck"], "skipped")
        self.assertEqual(report["blocking"], [])

        # Literal {{...}} inside user data in state must NEVER be falsely flagged.
        literal_nodes = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {
                "id": "s",
                "parent": "root",
                "type": "state",
                "props": {"values": {"note": "Keep {{not_an_expr}} verbatim"}},
            },
            {
                "id": "t",
                "parent": "root",
                "type": "text",
                "props": {"text": "{{note}}"},
            },
        ]
        lit_report = verifier.verify_nodes(literal_nodes)
        self.assertTrue(lit_report["ok"], lit_report)
        self.assertEqual(lit_report["blocking"], [])
        self.assertEqual(lit_report["warnings"], [])

    def test_tier1_unknown_var_error(self):
        # Unknown variable in computed declaration -> defaultEval fail
        bad_computed = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"a": 1}}},
            {
                "id": "c",
                "parent": "root",
                "type": "computed",
                "props": {"items": [{"name": "broken", "expr": "{{missingVar + 1}}"}]},
            },
            {"id": "t", "parent": "root", "type": "text", "props": {"text": "{{broken}}"}},
        ]
        report = verifier.verify_nodes(bad_computed)
        self.assertFalse(report["ok"])
        self.assertEqual(report["tier"], 1)
        self.assertEqual(report["coverage"]["defaultEval"], "fail")
        self.assertTrue(
            any("missingVar" in item["message"] for item in report["blocking"]),
            report["blocking"],
        )

        # Unknown variable inside a safe button action -> scriptedChecks fail
        bad_action_expr = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"a": 1}}},
            {
                "id": "b",
                "parent": "root",
                "type": "button",
                "props": {
                    "label": "Go",
                    "on": {"click": {"op": "set", "target": "a", "value": "{{ghostVar}}"}},
                },
            },
        ]
        act_report = verifier.verify_nodes(bad_action_expr)
        self.assertFalse(act_report["ok"])
        self.assertEqual(act_report["coverage"]["scriptedChecks"], "fail")
        self.assertTrue(
            any("ghostVar" in item["message"] for item in act_report["blocking"]),
            act_report["blocking"],
        )

    def test_tier1_invalid_action_target(self):
        # 1) Writing to undeclared target
        undeclared = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"x": 1}}},
            {
                "id": "b",
                "parent": "root",
                "type": "button",
                "props": {
                    "label": "Bad",
                    "on": {"click": {"op": "set", "target": "notDeclared", "value": 2}},
                },
            },
        ]
        r1 = verifier.verify_nodes(undeclared)
        self.assertFalse(r1["ok"])
        self.assertEqual(r1["coverage"]["scriptedChecks"], "fail")
        self.assertTrue(any("notDeclared" in b["message"] for b in r1["blocking"]))

        # 2) Writing to read-only computed key
        write_computed = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"x": 1}}},
            {
                "id": "c",
                "parent": "root",
                "type": "computed",
                "props": {"items": [{"name": "doubled", "expr": "{{x * 2}}"}]},
            },
            {
                "id": "b",
                "parent": "root",
                "type": "button",
                "props": {
                    "label": "Mutate computed",
                    "on": {"click": {"op": "set", "target": "doubled", "value": 10}},
                },
            },
        ]
        r2 = verifier.verify_nodes(write_computed)
        self.assertFalse(r2["ok"])
        self.assertEqual(r2["coverage"]["scriptedChecks"], "fail")
        self.assertTrue(any("doubled" in b["message"] for b in r2["blocking"]))

    def test_tier1_call_tool_validation_and_noop_host(self):
        # Unknown tool name rejected
        bad_tool = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"res": None, "st": ""}}},
            {
                "id": "b",
                "parent": "root",
                "type": "button",
                "props": {
                    "label": "Run",
                    "on": {
                        "click": {
                            "op": "callTool",
                            "tool": "nonexistent_tool",
                            "args": {},
                            "resultTarget": "res",
                            "statusTarget": "st",
                        }
                    },
                },
            },
        ]
        r_bad = verifier.verify_nodes(bad_tool)
        self.assertFalse(r_bad["ok"])
        self.assertEqual(r_bad["coverage"]["scriptedChecks"], "fail")
        self.assertTrue(any("nonexistent_tool" in b["message"] for b in r_bad["blocking"]))

        # Valid tool but invalid resultTarget (computed key) rejected
        bad_target = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"v": 1}}},
            {
                "id": "c",
                "parent": "root",
                "type": "computed",
                "props": {"items": [{"name": "ro", "expr": "{{v}}"}]},
            },
            {
                "id": "b",
                "parent": "root",
                "type": "button",
                "props": {
                    "label": "Convert",
                    "on": {
                        "click": {
                            "op": "callTool",
                            "tool": "unit_convert",
                            "args": {"value": 1, "from": "m", "to": "cm"},
                            "resultTarget": "ro",
                        }
                    },
                },
            },
        ]
        r_target = verifier.verify_nodes(bad_target)
        self.assertFalse(r_target["ok"])
        self.assertEqual(r_target["coverage"]["scriptedChecks"], "fail")

        # Valid tool & valid targets pass with strict NO-OP host
        good_tool = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {
                "id": "s",
                "parent": "root",
                "type": "state",
                "props": {"values": {"res": None, "st": "idle", "err": ""}},
            },
            {
                "id": "b",
                "parent": "root",
                "type": "button",
                "props": {
                    "label": "Convert",
                    "on": {
                        "click": {
                            "op": "callTool",
                            "tool": "unit_convert",
                            "args": {"value": 1, "from": "m", "to": "cm"},
                            "resultTarget": "res",
                            "statusTarget": "st",
                            "errorTarget": "err",
                        }
                    },
                },
            },
        ]
        r_good = verifier.verify_nodes(good_tool)
        self.assertTrue(r_good["ok"], r_good)
        self.assertEqual(r_good["coverage"]["scriptedChecks"], "pass")

    def test_tier1_graceful_node_unavailable_downgrade(self):
        for cmd in (None, "nonexistent_node_binary_forma_xyz"):
            with self.subTest(node_cmd=cmd):
                report = verifier.verify_nodes(GOLDEN_NODES, node_cmd=cmd)
                self.assertEqual(report["tier"], 1)
                self.assertEqual(report["coverage"]["static"], "pass")
                self.assertEqual(report["coverage"]["defaultEval"], "skipped")
                self.assertEqual(report["coverage"]["scriptedChecks"], "skipped")
                self.assertIn("node_unavailable", report["skipReasons"])
                self.assertTrue(report["ok"])

    def test_tier2_sandbox_pass_and_source_hash(self):
        node = make_sandbox_node(
            html="<canvas id='c'></canvas>",
            js="const g = 9.81; function step(dt) { return g * dt; }",
            initial_state={"gravity": 9.81},
        )
        report = verifier.verify_nodes([node], revision=2)
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["tier"], 2)
        self.assertTrue(report["hasSandbox"])
        self.assertFalse(report["hasDslDynamic"])
        self.assertEqual(report["coverage"]["static"], "pass")
        self.assertEqual(report["coverage"]["sandboxCompile"], "pass")
        self.assertEqual(report["coverage"]["defaultEval"], "skipped")
        self.assertEqual(report["coverage"]["scriptedChecks"], "skipped")
        self.assertEqual(
            report["sourceHashes"],
            {"sim": sandbox_contract.sandbox_source_hash(node)},
        )
        gate = sandbox_contract.can_run_sandbox_app(
            {"status": "done", "revision": 2, "verify": report}, node
        )
        self.assertTrue(gate["allowed"], gate)

    def test_tier2_sandbox_syntax_error_reports_line(self):
        bad_js = "const a = 1;\nconst b = 2;\nconst broken = (;\n"
        node = make_sandbox_node(js=bad_js)
        report = verifier.verify_nodes([node])
        self.assertFalse(report["ok"])
        self.assertEqual(report["tier"], 2)
        self.assertEqual(report["coverage"]["sandboxCompile"], "fail")
        self.assertTrue(report["blocking"])
        err = report["blocking"][0]
        self.assertEqual(err["nodeId"], "sim")
        self.assertEqual(err["field"], "js")
        self.assertEqual(err.get("line"), 3)
        self.assertIn("3", err["message"])

    def test_tier2_sandbox_blocks_external_cdn_and_empty_html_and_warns_caps(self):
        cdn_cases = [
            ("script_src", {"html": '<script src="https://cdn.example.com/x.js"></script><div>ok</div>'}),
            ("link_href", {"html": '<link rel="stylesheet" href="http://cdn.example.com/a.css"><div>ok</div>'}),
            ("css_import", {"css": '@import url("https://fonts.example.com/a.css");'}),
            ("js_fetch", {"js": 'const p = fetch("https://api.example.com/data");'}),
            ("js_ws", {"js": 'const ws = new WebSocket("wss://live.example.com");'}),
            ("empty_html", {"html": "   "}),
        ]
        for label, overrides in cdn_cases:
            with self.subTest(case=label):
                node = make_sandbox_node(**overrides)
                report = verifier.verify_nodes([node])
                self.assertFalse(report["ok"], (label, report))
                self.assertEqual(report["coverage"]["static"], "fail")
                self.assertTrue(report["blocking"])

        # Unsupported capability emits warning
        cap_node = make_sandbox_node(capabilities=["state", "network", "clipboard"])
        cap_report = verifier.verify_nodes([cap_node])
        self.assertTrue(cap_report["ok"], cap_report)
        self.assertTrue(
            any("network" in w["message"] for w in cap_report["warnings"]),
            cap_report["warnings"],
        )

    def test_tier2_vm_script_zero_execution(self):
        # If vm.Script ever executed this JS, the Node worker would exit(1) or throw!
        dangerous_js = (
            'process.exit(1);\n'
            'throw new Error("should_not_run");\n'
            'while (true) {}\n'
        )
        node = make_sandbox_node(js=dangerous_js)
        report = verifier.verify_nodes([node])
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["coverage"]["sandboxCompile"], "pass")
        # Follow-up daemon call proves worker stayed alive and never executed process.exit(1)
        report2 = verifier.verify_nodes([make_sandbox_node(js="const ok = 42;")])
        self.assertTrue(report2["ok"], report2)

    def test_tier2_mixed_dsl_and_sandbox_double_check(self):
        good_sandbox = make_sandbox_node(ident="sim")
        good_dsl = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"n": 3}}},
            {"id": "t", "parent": "root", "type": "text", "props": {"text": "Count: {{n}}"}},
        ]
        # Both valid -> both defaultEval/scriptedChecks and sandboxCompile pass
        r_ok = verifier.verify_nodes([*good_dsl, good_sandbox])
        self.assertTrue(r_ok["ok"], r_ok)
        self.assertEqual(r_ok["tier"], 2)
        self.assertTrue(r_ok["hasDslDynamic"])
        self.assertTrue(r_ok["hasSandbox"])
        self.assertEqual(r_ok["coverage"]["defaultEval"], "pass")
        self.assertEqual(r_ok["coverage"]["scriptedChecks"], "pass")
        self.assertEqual(r_ok["coverage"]["sandboxCompile"], "pass")

        # Valid sandbox + broken DSL computed -> overall ok=False
        broken_dsl = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"n": 3}}},
            {
                "id": "c",
                "parent": "root",
                "type": "computed",
                "props": {"items": [{"name": "bad", "expr": "{{unknownX}}"}]},
            },
            {"id": "t", "parent": "root", "type": "text", "props": {"text": "{{bad}}"}},
            good_sandbox,
        ]
        r_bad_dsl = verifier.verify_nodes(broken_dsl)
        self.assertFalse(r_bad_dsl["ok"])
        self.assertEqual(r_bad_dsl["coverage"]["sandboxCompile"], "pass")
        self.assertEqual(r_bad_dsl["coverage"]["defaultEval"], "fail")

        # Valid DSL + broken sandbox JS -> overall ok=False
        r_bad_sb = verifier.verify_nodes([*good_dsl, make_sandbox_node(js="function ( {}")])
        self.assertFalse(r_bad_sb["ok"])
        self.assertEqual(r_bad_sb["coverage"]["defaultEval"], "pass")
        self.assertEqual(r_bad_sb["coverage"]["sandboxCompile"], "fail")

    def test_tier2_missing_node_blocks_sandbox(self):
        node = make_sandbox_node()
        report = verifier.verify_nodes([node], node_cmd=None)
        self.assertFalse(report["ok"])
        self.assertEqual(report["tier"], 2)
        self.assertEqual(report["coverage"]["sandboxCompile"], "skipped")
        self.assertIn("node_unavailable", report["skipReasons"])
        gate = sandbox_contract.can_run_sandbox_app(
            {"status": "done", "revision": 1, "verify": report}, node
        )
        self.assertFalse(gate["allowed"])


class GenerationVerifierRepairTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(setattr, store, "FILE", store.FILE)
        store.init(Path(self.tmp.name) / "forma.sqlite3")

    def _encode_stream(self, nodes):
        packets = [
            {
                "type": "response.output_text.delta",
                "delta": "\n".join(map(store.encode, nodes)),
            },
            {"type": "response.completed"},
        ]
        return io.BytesIO(
            b"".join(b"data: " + json.dumps(p).encode("utf-8") + b"\n\n" for p in packets)
        )

    def test_verifier_triggers_bounded_one_shot_repair_and_succeeds(self):
        chat, mid, _ = store.start_turn(None, "做个物理模拟", "ver-repair-ok-000001", None)
        broken_node = make_sandbox_node(js="const a = 1;\nconst bad = (;\n")
        fixed_node = make_sandbox_node(js="const a = 1;\nconst good = a + 1;\n")
        streams = [self._encode_stream([broken_node]), self._encode_stream([fixed_node])]
        emitted = []

        with patch.object(generation, "upstream", side_effect=streams) as up:
            generation.generate(
                chat,
                mid,
                threading.Event(),
                lambda k, d: emitted.append((k, d)),
                SimpleNamespace(model="fixture"),
                web_mode="off",
            )

        self.assertEqual(len(up.call_args_list), 2)
        # Second call developer feedback should contain syntax error info
        repair_feedback = up.call_args_list[1].args[2][-1]["content"]
        self.assertIn("sim", repair_feedback)
        self.assertIn("js", repair_feedback)

        saved = store.chat_detail(chat)["messages"][-1]
        self.assertEqual(saved["status"], "done")
        self.assertEqual(saved["revision"], 2)
        self.assertEqual(saved["nodes"], [fixed_node])
        self.assertIsInstance(saved["verify"], dict)
        self.assertTrue(saved["verify"]["ok"])
        self.assertEqual(saved["verify"]["revision"], 2)
        self.assertEqual(
            saved["verify"]["sourceHashes"],
            {"sim": sandbox_contract.sandbox_source_hash(fixed_node)},
        )
        self.assertEqual(sum(e["kind"] == "repair" for e in saved["events"]), 1)
        self.assertEqual(sum(e["kind"] == "verify" for e in saved["events"]), 1)

        verify_events = [d for k, d in emitted if k == "verify"]
        self.assertEqual(len(verify_events), 1)
        self.assertEqual(verify_events[0]["report"], saved["verify"])
        finish_events = [d for k, d in emitted if k == "finish"]
        self.assertEqual(len(finish_events), 1)
        self.assertEqual(finish_events[0]["verify"], saved["verify"])
        self.assertEqual(finish_events[0]["revision"], 2)

    def test_verifier_repair_is_strictly_bounded_to_one_retry(self):
        chat, mid, _ = store.start_turn(None, "做个物理模拟", "ver-repair-cap-00001", None)
        broken1 = make_sandbox_node(js="const bad1 = (;\n")
        broken2 = make_sandbox_node(js="const bad2 = [;\n")
        broken3 = make_sandbox_node(js="const never_reached = 1;")
        streams = [
            self._encode_stream([broken1]),
            self._encode_stream([broken2]),
            self._encode_stream([broken3]),
        ]
        emitted = []

        with patch.object(generation, "upstream", side_effect=streams) as up:
            generation.generate(
                chat,
                mid,
                threading.Event(),
                lambda k, d: emitted.append((k, d)),
                SimpleNamespace(model="fixture"),
                web_mode="off",
            )

        # Must NEVER recurse a second time!
        self.assertEqual(len(up.call_args_list), 2)
        saved = store.chat_detail(chat)["messages"][-1]
        self.assertEqual(saved["revision"], 2)
        self.assertEqual(sum(e["kind"] == "repair" for e in saved["events"]), 1)
        self.assertIsInstance(saved["verify"], dict)
        self.assertFalse(saved["verify"]["ok"])
        self.assertEqual(saved["verify"]["revision"], 2)
        self.assertEqual(saved["verify"]["coverage"]["sandboxCompile"], "fail")
        self.assertTrue(saved["verify"]["blocking"])
        gate = sandbox_contract.can_run_sandbox_app(saved, saved["nodes"][0])
        self.assertFalse(gate["allowed"])


if __name__ == "__main__":
    unittest.main()
