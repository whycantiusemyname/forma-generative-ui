import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import serve
from server import generation, sandbox_contract, store


class Phase30ContractTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        store.init(Path(self.tmp.name) / "forma.sqlite3")
        self.chat, self.mid, _ = store.start_turn(None, "hello", "a" * 24, None)

    def tearDown(self):
        self.tmp.cleanup()

    def test_counterexamples_key_regex_emoji_nested_key_and_activity_sets(self):
        # Counterexample 1 & 4: key sets align across regular, activity, and invalid keys
        nodes = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"ok": 1}}},
            {"id": "bad_bind", "parent": "root", "type": "input", "props": {"bind": "a.b"}},
            {"id": "clock", "parent": "root", "type": "countdown", "props": {"seconds": 10}},
            {
                "id": "tasks",
                "parent": "root",
                "type": "list",
                "props": {"editable": True, "bind": "items"},
            },
            {
                "id": "app",
                "parent": "root",
                "type": "sandbox-app",
                "props": {"bind": "simState", "html": "<div/>"},
            },
        ]
        sets = store.state_key_sets(nodes)
        self.assertEqual(sets["version"], 2)
        self.assertEqual(sets["writableKeys"], {"ok", "simState"})
        self.assertEqual(sets["activityKeys"], {"clock": "countdown", "items": "list"})
        self.assertEqual(sets["persistableKeys"], {"ok", "simState", "clock", "items"})

        # Counterexample 2: 2001 emojis (2001 code points <= 4000) accepted; 4001 rejected
        self.assertTrue(store.valid_json("😀" * 2001))
        self.assertFalse(store.valid_json("😀" * 4001))

        # Counterexample 3: 128-char nested key accepted; 129-char nested key rejected
        self.assertTrue(store.valid_json({"k" * 128: 1}))
        self.assertFalse(store.valid_json({"k" * 129: 1}))

    def test_single_sandbox_app_detected_as_v2(self):
        nodes = [
            {
                "id": "sim",
                "parent": "root",
                "type": "sandbox-app",
                "props": {"bind": "simState", "html": "<canvas></canvas>"},
            }
        ]
        self.assertEqual(store.detect_protocol_version(nodes), 2)
        store.save_reply(self.mid, "", nodes, [], "done")
        state = store.change_state(self.mid, {"simState": {"gravity": 9.8}}, expected_revision=1)
        self.assertEqual(state["simState"]["gravity"], 9.8)

    def test_revision_409_before_and_after_redeclaration_on_retry_and_repair(self):
        nodes_v1 = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"x": 1}}},
            {"id": "t", "parent": "root", "type": "text", "props": {"text": "{{x}}"}},
        ]
        store.save_reply(self.mid, "", nodes_v1, [], "error")
        store.change_state(self.mid, {"x": 2}, expected_revision=1)
        self.assertEqual(store.get_revision(self.mid), 1)

        # Manual retry increments revision and clears nodes & state
        store.start_turn(self.chat, "", "b" * 24, retry=self.mid)
        self.assertEqual(store.get_revision(self.mid), 2)

        # Timing 1: stale rev=1 PATCH arrives BEFORE new nodes are declared (empty nodes)
        with self.assertRaises(store.StaleRevisionError) as ctx1:
            store.change_state(self.mid, {"x": 99}, expected_revision=1)
        self.assertEqual(ctx1.exception.current_revision, 2)
        detail = store.chat_detail(self.chat)
        msg = next(m for m in detail["messages"] if m["id"] == self.mid)
        self.assertEqual(msg["state"], {})

        # Timing 2: new revision declares same key "x" and writes new value; stale rev=1 still gets 409
        store.save_reply(self.mid, "", nodes_v1, [], "done")
        store.change_state(self.mid, {"x": 42}, expected_revision=2)
        with self.assertRaises(store.StaleRevisionError) as ctx2:
            store.change_state(self.mid, {"x": 99}, expected_revision=1)
        self.assertEqual(ctx2.exception.current_revision, 2)
        detail2 = store.chat_detail(self.chat)
        msg2 = next(m for m in detail2["messages"] if m["id"] == self.mid)
        self.assertEqual(msg2["state"], {"x": 42})

        # Auto-repair reset also increments revision and clears state & verify
        rev3 = store.reset_reply_for_repair(self.mid, [])
        self.assertEqual(rev3, 3)
        detail3 = store.chat_detail(self.chat)
        msg3 = next(m for m in detail3["messages"] if m["id"] == self.mid)
        self.assertEqual(msg3["state"], {})
        self.assertEqual(msg3["revision"], 3)
        self.assertIsNone(msg3["verify"])

    def test_sandbox_80kb_budget_and_no_preview(self):
        large_js = "// 中文注释 {{literal}}\n" + ("const a = 1;\n" * 4200)
        node = {
            "id": "sim",
            "parent": "root",
            "type": "sandbox-app",
            "props": {
                "title": "Demo",
                "html": "<div id='app'>{{raw}}</div>",
                "js": large_js,
                "bind": "simState",
                "initialState": {"count": 0},
                "capabilities": ["state", "resize"],
            },
        }
        self.assertGreater(len(store.encode(node["props"])), 24000)
        self.assertLess(len(store.encode(node["props"]).encode("utf-8")), 80000)

        emitted = []

        def fake_records(*args, **kwargs):
            yield ("preview", node)
            yield ("item", node)
            yield ("complete", None)

        with mock.patch.object(generation, "model_records", side_effect=fake_records):
            generation.generate(
                self.chat,
                self.mid,
                mock.Mock(is_set=lambda: False),
                lambda k, v: emitted.append((k, v)),
                mock.Mock(model="test-model"),
            )

        self.assertFalse(any(k == "preview" for k, _ in emitted))
        detail = store.chat_detail(self.chat)
        saved = next(m for m in detail["messages"] if m["id"] == self.mid)
        self.assertEqual(len(saved["nodes"]), 1)
        self.assertEqual(saved["nodes"][0]["props"]["js"], large_js)

    def test_sandbox_run_gate_and_cross_language_hash(self):
        node = {
            "id": "sim",
            "type": "sandbox-app",
            "props": {
                "bind": "simState",
                "capabilities": ["state", "resize"],
                "html": "<div id='app'>中文 {{literal}} 😀</div>",
                "css": "body{margin:0}",
                "js": "const x = '{{not_expr}}';",
                "initialState": {"z": 1, "a": ["中文", True, None]},
            },
        }
        py_hash = sandbox_contract.sandbox_source_hash(node)
        js_hash = subprocess.check_output(
            [
                "node",
                "--input-type=module",
                "-e",
                f"import {{sandboxSourceHash}} from './src/sandbox-contract.js'; console.log(sandboxSourceHash({json.dumps(node, ensure_ascii=False)}));",
            ],
            text=True,
            encoding="utf-8",
        ).strip()
        self.assertEqual(py_hash, js_hash)

        good_verify = {
            "ok": True,
            "revision": 1,
            "blocking": [],
            "coverage": {"static": "pass", "sandboxCompile": "pass", "defaultEval": "skipped"},
            "hasDslDynamic": False,
            "sourceHashes": {"sim": py_hash},
        }
        # Allowed for both done and example
        self.assertTrue(
            sandbox_contract.can_run_sandbox_app(
                {"status": "done", "revision": 1, "verify": good_verify}, node
            )["allowed"]
        )
        self.assertTrue(
            sandbox_contract.can_run_sandbox_app(
                {"status": "example", "revision": 1, "verify": good_verify}, node
            )["allowed"]
        )
        # Blocked when streaming, missing report, revision mismatch, skipped compile, mixed skipped eval, or source mismatch
        self.assertEqual(
            sandbox_contract.can_run_sandbox_app(
                {"status": "streaming", "revision": 1, "verify": good_verify}, node
            )["reason"],
            "streaming",
        )
        self.assertEqual(
            sandbox_contract.can_run_sandbox_app({"status": "done", "revision": 1}, node)["reason"],
            "missing_report",
        )
        self.assertEqual(
            sandbox_contract.can_run_sandbox_app(
                {"status": "done", "revision": 2, "verify": good_verify}, node
            )["reason"],
            "revision_mismatch",
        )
        skipped = {
            **good_verify,
            "coverage": {"static": "pass", "sandboxCompile": "skipped"},
        }
        self.assertEqual(
            sandbox_contract.can_run_sandbox_app(
                {"status": "done", "revision": 1, "verify": skipped}, node
            )["reason"],
            "required_check_skipped",
        )
        mixed_skipped = {**good_verify, "hasDslDynamic": True}
        self.assertEqual(
            sandbox_contract.can_run_sandbox_app(
                {"status": "done", "revision": 1, "verify": mixed_skipped}, node
            )["reason"],
            "required_check_skipped",
        )
        tampered = {**node, "props": {**node["props"], "js": "const x = 2;"}}
        self.assertEqual(
            sandbox_contract.can_run_sandbox_app(
                {"status": "done", "revision": 1, "verify": good_verify}, tampered
            )["reason"],
            "source_mismatch",
        )

    def test_recent_messages_matches_full_history_slice(self):
        with store.db() as c:
            for i in range(25):
                c.execute(
                    "INSERT INTO messages(id,chat,role,text,status,created) VALUES(?,?,?,?,?,?)",
                    (f"m{i:03d}", self.chat, "user" if i % 2 == 0 else "assistant", f"msg {i}", "done", float(i)),
                )
        full = [m for m in store.chat_detail(self.chat)["messages"] if m["id"] != self.mid][-12:]
        windowed = store.recent_messages(self.chat, exclude_mid=self.mid, limit=12)
        self.assertEqual(full, windowed)

    def test_cross_language_canonical_hash_floats_exponents_and_numeric_keys(self):
        from server import verifier

        cases = [
            ("int_valued_float", 1.0),
            ("neg_zero", -0.0),
            ("scientific_small", 1e-7),
            ("decimal_fraction", 0.15),
            ("numeric_keys", {"2": "a", "10": "b", "1": "c"}),
            (
                "nested_mix",
                {
                    "2": 1.0,
                    "10": 1e-7,
                    "nested": {"100": -0.0, "20": 3.141592653589793, "中文": [1.0, 2, 1e-7]},
                },
            ),
        ]
        for label, init_state in cases:
            with self.subTest(case=label):
                node = {
                    "id": "sim",
                    "parent": "root",
                    "type": "sandbox-app",
                    "props": {
                        "title": "Hash Parity",
                        "bind": "simState",
                        "capabilities": ["state", "resize"],
                        "initialState": init_state,
                        "html": "<div id='app'>ok</div>",
                        "css": "body{margin:0}",
                        "js": "const x = 1;",
                    },
                }
                report = verifier.verify_nodes([node], revision=1)
                self.assertTrue(report["ok"], report)
                payload = json.dumps(
                    {
                        "message": {"status": "done", "revision": 1, "verify": report},
                        "node": node,
                        "tampered": {**node, "props": {**node["props"], "js": "const x = 2;"}},
                    },
                    ensure_ascii=False,
                )
                out = subprocess.check_output(
                    [
                        "node",
                        "--input-type=module",
                        "-e",
                        (
                            "import {canRunSandboxApp} from './src/sandbox-contract.js';"
                            "const d = JSON.parse(process.argv[1]);"
                            "console.log(JSON.stringify({"
                            "ok: canRunSandboxApp(d.message, d.node),"
                            "tampered: canRunSandboxApp(d.message, d.tampered)"
                            "}));"
                        ),
                        payload,
                    ],
                    text=True,
                    encoding="utf-8",
                ).strip()
                res = json.loads(out)
                self.assertEqual(res["ok"], {"allowed": True, "reason": "verified"})
                self.assertEqual(res["tampered"], {"allowed": False, "reason": "source_mismatch"})


if __name__ == "__main__":
    unittest.main()
