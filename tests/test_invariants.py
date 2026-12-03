import io
import json
import random
import subprocess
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
from server import generation, sandbox_contract, store

ROOT = Path(__file__).resolve().parent.parent


def _run_node(script, payload):
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps(payload, ensure_ascii=False),
        text=True,
        encoding="utf-8",
        capture_output=True,
        cwd=str(ROOT),
        check=True,
    )
    return json.loads(proc.stdout.strip())


def _legacy_context_for(chat, mid):
    """Exact pre-optimization full-history scan reference implementation."""
    history = [m for m in store.chat_detail(chat)["messages"] if m["id"] != mid][-12:]
    for message in history:
        if "displayNodes" in message:
            message["nodes"] = message["displayNodes"]
    latest = next(
        (m for m in reversed(history) if m["role"] == "assistant" and m["nodes"]), None
    )
    turns = []
    remaining = 18000
    for m in reversed(history):
        current = not turns
        text = m["text"] if current else m["text"][:2500]
        if m["role"] == "assistant" and m["nodes"]:
            fields = {"state": m["state"], "nodes": m["nodes"]}
            budget = min(9500, remaining - len(text) - 34)
            if (
                store.detect_protocol_version(m["nodes"]) == 2
                and len(store.encode(fields)) > budget
            ):
                fields = generation.summarize_v2(m["nodes"], m["state"], budget)
            elif store.detect_protocol_version(m["nodes"]) == 1 and (
                m is not latest or len(store.encode(fields)) > 9500
            ):
                fields["nodes"] = [
                    {
                        "id": n["id"],
                        "type": n["type"],
                        **{
                            k: n["props"][k]
                            for k in ("bind", "label", "title", "default")
                            if k in n["props"]
                        },
                    }
                    for n in m["nodes"][:48]
                ]
            view = store.encode(fields)
            if len(view) <= remaining:
                text += "\nPrevious UI and saved values: " + view
        if not current and len(text) > remaining:
            break
        if text:
            turns.append({"role": m["role"], "content": text})
            remaining -= len(text)
    prior = [n["type"] for n in latest["nodes"]] if latest else []
    return list(reversed(turns)), prior


def _generate_random_tree(rng):
    nodes = []
    is_v2 = rng.random() < 0.75
    if is_v2:
        nodes.append(
            {"id": "proto", "parent": "root", "type": "protocol", "props": {"version": 2}}
        )
        key_pool = [
            "alpha",
            "beta",
            "gamma",
            "rows",
            "flag",
            "a.b",
            "pi",
            "__proto__",
            "1bad",
            "valid_key-1",
        ]
        state_vals = {
            rng.choice(key_pool): rng.randint(0, 10) for _ in range(rng.randint(1, 5))
        }
        nodes.append(
            {"id": "st", "parent": "root", "type": "state", "props": {"values": state_vals}}
        )
        if rng.random() < 0.7:
            nodes.append(
                {
                    "id": "comp",
                    "parent": "root",
                    "type": "computed",
                    "props": {
                        "items": [
                            {
                                "name": rng.choice(
                                    ["derived_1", "alpha", "pi", "a.b", "sumVal"]
                                ),
                                "expr": "{{1}}",
                            },
                            {"name": "derived_2", "expr": "{{2}}"},
                        ]
                    },
                }
            )

    kinds = [
        "card",
        "input",
        "slider",
        "countdown",
        "list",
        "plot-surface",
        "sandbox-app",
        "button",
    ]
    bind_pool = [
        None,
        "alpha",
        "bound_a",
        "bound_b",
        "a.b",
        "pi",
        "__proto__",
        "clock_bind",
        "list_bind",
    ]
    visual_ids = ["root"]
    for i in range(rng.randint(2, 10)):
        kind = rng.choice(kinds)
        ident = visual_ids[-1] if (rng.random() < 0.1 and len(visual_ids) > 1) else f"n_{i}"
        parent = "missing_parent" if rng.random() < 0.1 else rng.choice(visual_ids)
        props = {}
        bind = rng.choice(bind_pool)
        if bind is not None:
            props["bind"] = bind
        if kind == "list":
            props["editable"] = rng.random() < 0.5
        if kind == "plot-surface":
            if rng.random() < 0.5:
                props["xBind"] = rng.choice(["px", "a.b", "pi"])
            if rng.random() < 0.5:
                props["yBind"] = rng.choice(["py", "alpha"])
        if kind == "sandbox-app":
            props["html"] = "<div>ok</div>"
        nodes.append({"id": ident, "parent": parent, "type": kind, "props": props})
        if parent != "missing_parent" and ident != "root":
            visual_ids.append(ident)
    return nodes


class CrossLanguageInvariantTests(unittest.TestCase):
    def test_inv1_state_key_sets_match_js_compile_ir(self):
        rng = random.Random(202601)
        trees = [_generate_random_tree(rng) for _ in range(80)]

        js_script = """
import { readFileSync } from "node:fs";
import { compileIR } from "./src/runtime-core.js";
const trees = JSON.parse(readFileSync(0, "utf8"));
const out = trees.map((nodes) => {
  const ir = compileIR(nodes);
  return {
    version: ir.version,
    writableKeys: [...ir.writableKeys].sort(),
    activityKeys: Object.fromEntries(ir.activityKeys),
    persistableKeys: [...ir.persistableKeys].sort(),
    computedKeys: [...ir.computedKeys].sort(),
  };
});
console.log(JSON.stringify(out));
"""
        js_results = _run_node(js_script, trees)
        self.assertEqual(len(js_results), len(trees))

        for idx, (nodes, js_info) in enumerate(zip(trees, js_results)):
            py_info = store.state_key_sets(nodes)
            py_norm = {
                "version": py_info["version"],
                "writableKeys": sorted(py_info["writableKeys"]),
                "activityKeys": py_info["activityKeys"],
                "persistableKeys": sorted(py_info["persistableKeys"]),
                "computedKeys": sorted(py_info["computedKeys"]),
            }
            self.assertEqual(py_norm, js_info, f"Mismatch on tree #{idx}: {nodes}")

    def test_inv2_unicode_emoji_nested_key_and_json_parity(self):
        cases = [
            None,
            True,
            False,
            0,
            -42,
            3.14159,
            "",
            "hello",
            "中文测试",
            "😀" * 2001,
            "😀" * 4000,
            "😀" * 4001,
            "a" * 4000,
            "a" * 4001,
            {"k" * 128: 1},
            {"k" * 129: 1},
            {"😀" * 128: 1},
            {"😀" * 129: 1},
            {"nested": {"deeper": {"k" * 128: "ok"}}},
            {"nested": {"deeper": {"k" * 129: "too_long"}}},
            [[[[[[1]]]]]],
            [[[[[[[1]]]]]]],
            list(range(200)),
            list(range(201)),
            {f"k{i}": i for i in range(64)},
            {f"k{i}": i for i in range(65)},
            {"constructor": 1},
            {"prototype": 1},
            {"__proto__": 1},
            {"nested": {"constructor": 2}},
            {"arr": [{"__proto__": 3}]},
            {"safe": [1, "中文😀", True, None, {"x": 2}]},
        ]

        js_script = """
import { readFileSync } from "node:fs";
import { assertProtocolJson } from "./src/runtime-core.js";
const cases = JSON.parse(readFileSync(0, "utf8"));
const out = cases.map((value) => {
  try {
    assertProtocolJson(value);
    return true;
  } catch {
    return false;
  }
});
console.log(JSON.stringify(out));
"""
        js_results = _run_node(js_script, cases)
        for idx, (val, js_ok) in enumerate(zip(cases, js_results)):
            py_ok = store.valid_json(val)
            self.assertEqual(py_ok, js_ok, f"INV-2 parity mismatch on case #{idx}")


class StoreAndSandboxInvariantTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        folder = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.object(store, "FILE", None))
        store.init(Path(folder) / "inv.sqlite3")
        self.http = self.stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        self.http.api = SimpleNamespace(model="fixture", provider="openai", key="")
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join)
        self.addCleanup(self.http.shutdown)

    def _patch_state(self, mid, body_bytes_or_dict):
        conn = HTTPConnection(*self.http.server_address, timeout=5)
        try:
            raw = (
                body_bytes_or_dict
                if isinstance(body_bytes_or_dict, (bytes, bytearray))
                else store.encode(body_bytes_or_dict).encode("utf-8")
            )
            conn.request(
                "PATCH",
                f"/api/messages/{mid}/state",
                raw,
                {"Content-Type": "application/json"},
            )
            res = conn.getresponse()
            return res.status, json.loads(res.read().decode("utf-8"))
        finally:
            conn.close()

    def _raw_state(self, mid):
        with store.db() as c:
            return c.execute("SELECT state FROM messages WHERE id=?", (mid,)).fetchone()[0]

    def test_inv3_transactional_patch_all_four_clauses(self):
        chat, mid, _ = store.start_turn(None, "inv3", "inv3-test-msg-00000001", None)
        nodes = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {
                "id": "s",
                "parent": "root",
                "type": "state",
                "props": {"values": {"a": 0, "b": 0, "big1": [], "big2": ""}},
            },
            {"id": "t", "parent": "root", "type": "text", "props": {"text": "{{a}} {{b}}"}},
        ]
        store.save_reply(mid, "", nodes, [], "done")

        # Clause (a): same-rev disjoint keys merge cleanly (even concurrently)
        results = {}

        def worker(key, val):
            results[key] = self._patch_state(mid, {"revision": 1, "changes": {key: val}})

        t1 = threading.Thread(target=worker, args=("a", 11))
        t2 = threading.Thread(target=worker, args=("b", 22))
        t1.start()
        t2.start()
        t1.join()
        t2.join()
        self.assertEqual(results["a"][0], 200)
        self.assertEqual(results["b"][0], 200)
        self.assertEqual(json.loads(self._raw_state(mid)), {"a": 11, "b": 22})

        # Clause (b): same-rev same-key serialized writes keep last committed value
        for v in (101, 202, 303):
            code, body = self._patch_state(mid, {"revision": 1, "changes": {"a": v}})
            self.assertEqual(code, 200)
            self.assertEqual(body["state"]["a"], v)
        self.assertEqual(json.loads(self._raw_state(mid))["a"], 303)

        # Clause (d): >128KB request body -> 400 & DB unchanged
        before_oversize = self._raw_state(mid)
        huge_body = b'{"revision":1,"changes":{"big2":"' + (b"x" * 130000) + b'"}}'
        code, _ = self._patch_state(mid, huge_body)
        self.assertEqual(code, 400)
        self.assertEqual(self._raw_state(mid), before_oversize)

        # Clause (d) part 2: two valid <128KB patches whose merged UTF-8 state > 128KB -> 400 & DB unchanged
        code1, _ = self._patch_state(
            mid, {"revision": 1, "changes": {"big1": ["文" * 3000] * 14}}
        )
        self.assertEqual(code1, 200)
        before_merged = self._raw_state(mid)
        code2, _ = self._patch_state(
            mid, {"revision": 1, "changes": {"big2": "文" * 1500}}
        )
        self.assertEqual(code2, 400)
        self.assertEqual(self._raw_state(mid), before_merged)

        # Clause (c): stale revision -> 409 & DB unchanged
        new_rev = store.reset_reply_for_repair(mid, [])
        self.assertEqual(new_rev, 2)
        store.save_reply(mid, "", nodes, [], "done")
        code_ok, _ = self._patch_state(mid, {"revision": 2, "changes": {"a": 777}})
        self.assertEqual(code_ok, 200)
        before_stale = self._raw_state(mid)
        code_stale, stale_body = self._patch_state(
            mid, {"revision": 1, "changes": {"a": 999}}
        )
        self.assertEqual(code_stale, 409)
        self.assertEqual(stale_body["code"], "stale_revision")
        self.assertEqual(stale_body["revision"], 2)
        self.assertEqual(self._raw_state(mid), before_stale)

    def test_inv5_80kb_chinese_literal_roundtrip_and_hash_parity(self):
        chat, mid, _ = store.start_turn(None, "大沙箱", "inv5-test-msg-00000001", None)
        # Near 80 KB UTF-8 with multi-byte Chinese, emoji, and {{literal}} tokens
        js_chunk = "// 中文物理注释 😀 {{literal_not_expr}}\nfunction step(x) { return x + 1; }\n"
        js_code = js_chunk * 820
        html_code = "<div id='root' data-tpl='{{raw_html}}'>中文界面 {{not_evaluated}}</div>"
        css_code = ".box::after { content: '{{keep_css}}'; /* 中文 */ }"
        init_state = {"title": "双摆 {{keep_state}}", "gravity": 9.81, "tags": ["甲", "乙"]}

        node = {
            "id": "sim_big",
            "parent": "root",
            "type": "sandbox-app",
            "props": {
                "title": "大体积沙箱演示",
                "bind": "simState",
                "capabilities": ["state", "resize"],
                "html": html_code,
                "css": css_code,
                "js": js_code,
                "initialState": init_state,
            },
        }
        encoded_bytes = len(store.encode(node["props"]).encode("utf-8"))
        self.assertGreater(encoded_bytes, 65000)
        self.assertLessEqual(encoded_bytes, 80000)

        stream = io.BytesIO(
            b"data: "
            + json.dumps(
                {"type": "response.output_text.delta", "delta": store.encode(node)}
            ).encode("utf-8")
            + b"\n\ndata: "
            + json.dumps({"type": "response.completed"}).encode("utf-8")
            + b"\n\n"
        )
        with patch.object(generation, "upstream", return_value=stream):
            generation.generate(
                chat,
                mid,
                threading.Event(),
                lambda *_: None,
                SimpleNamespace(model="fixture"),
                web_mode="off",
            )

        saved = store.chat_detail(chat)["messages"][-1]
        self.assertEqual(saved["status"], "done")
        self.assertEqual(len(saved["nodes"]), 1)
        saved_node = saved["nodes"][0]
        # Exact byte-for-byte round-trip preservation
        self.assertEqual(saved_node["props"]["html"], html_code)
        self.assertEqual(saved_node["props"]["css"], css_code)
        self.assertEqual(saved_node["props"]["js"], js_code)
        self.assertEqual(saved_node["props"]["initialState"], init_state)

        py_hash = sandbox_contract.sandbox_source_hash(saved_node)
        self.assertEqual(saved["verify"]["ok"], True)
        self.assertEqual(saved["verify"]["sourceHashes"]["sim_big"], py_hash)
        self.assertTrue(sandbox_contract.can_run_sandbox_app(saved, saved_node)["allowed"])

        # JS hash parity + JS evaluateTree literal-only preservation (no 64k budget blowup!)
        js_check = _run_node(
            """
import { readFileSync } from "node:fs";
import { evaluateTree } from "./src/runtime-core.js";
import { sandboxSourceHash, canRunSandboxApp } from "./src/sandbox-contract.js";
const saved = JSON.parse(readFileSync(0, "utf8"));
const node = saved.nodes[0];
const tree = evaluateTree({ nodes: saved.nodes, state: {} });
console.log(JSON.stringify({
  jsHash: sandboxSourceHash(node),
  gate: canRunSandboxApp(saved, node),
  diagnostics: tree.diagnostics,
  renderedProps: tree.roots[0].props,
}));
""",
            saved,
        )
        self.assertEqual(js_check["jsHash"], py_hash)
        self.assertTrue(js_check["gate"]["allowed"])
        self.assertEqual(js_check["diagnostics"], [])
        self.assertEqual(js_check["renderedProps"]["html"], html_code)
        self.assertEqual(js_check["renderedProps"]["css"], css_code)
        self.assertEqual(js_check["renderedProps"]["js"], js_code)
        self.assertEqual(js_check["renderedProps"]["initialState"], init_state)

        # >80,000 UTF-8 bytes must be rejected by generation
        chat2, mid2, _ = store.start_turn(None, "超限沙箱", "inv5-test-msg-00000002", None)
        oversize_node = {
            **node,
            "id": "sim_over",
            "props": {**node["props"], "js": "中" * 28000},
        }
        self.assertGreater(len(store.encode(oversize_node["props"]).encode("utf-8")), 80000)
        stream2 = io.BytesIO(
            b"data: "
            + json.dumps(
                {"type": "response.output_text.delta", "delta": store.encode(oversize_node)}
            ).encode("utf-8")
            + b"\n\ndata: "
            + json.dumps({"type": "response.completed"}).encode("utf-8")
            + b"\n\n"
        )
        with patch.object(generation, "upstream", return_value=stream2):
            generation.generate(
                chat2,
                mid2,
                threading.Event(),
                lambda *_: None,
                SimpleNamespace(model="fixture"),
                web_mode="off",
            )
        saved2 = store.chat_detail(chat2)["messages"][-1]
        self.assertEqual(saved2["nodes"], [])
        self.assertEqual(saved2["status"], "error")

    def test_context_for_sql_window_equivalence_24_and_1020_messages(self):
        v1_nodes = [
            {"id": "c1", "parent": "root", "type": "card", "props": {"title": "旧卡片"}},
            {"id": "sl", "parent": "c1", "type": "slider", "props": {"label": "值", "bind": "val", "default": 5}},
        ]
        v2_nodes = [
            {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
            {"id": "s", "parent": "root", "type": "state", "props": {"values": {"x": 1}}},
            {"id": "t", "parent": "root", "type": "text", "props": {"text": "{{x}}"}},
        ]
        display_nodes = [
            {"id": "c1", "parent": "root", "type": "card", "props": {"title": "已适配卡片"}},
        ]

        for total in (24, 1020):
            with self.subTest(messages=total):
                chat = f"chat_window_{total}"
                rows = []
                for i in range(total):
                    mid = f"m_{total}_{i:04d}"
                    role = "user" if i % 2 == 0 else "assistant"
                    if role == "user":
                        nodes_json = "[]"
                        state_json = "{}"
                        text = f"用户提问 {i} " + ("内容" * (i % 5))
                    else:
                        use_v2 = (i % 4) == 3
                        nodes_json = store.encode(v2_nodes if use_v2 else v1_nodes)
                        state_json = store.encode({"x": i} if use_v2 else {"val": i % 10})
                        text = f"助手回复 {i}"
                    rows.append((mid, chat, role, text, nodes_json, state_json, "done", float(i)))

                with store.db() as c:
                    c.execute(
                        "INSERT INTO chats(id,title,preset,updated) VALUES(?,?,NULL,?)",
                        (chat, f"Bench {total}", float(total)),
                    )
                    c.executemany(
                        "INSERT INTO messages(id,chat,role,text,nodes,state,status,created) VALUES(?,?,?,?,?,?,?,?)",
                        rows,
                    )
                    # Add a displayNodes view override on one of the recent assistant messages
                    view_mid = f"m_{total}_{total - 3:04d}"
                    c.execute(
                        "INSERT INTO message_views(message_id,nodes) VALUES(?,?)",
                        (view_mid, store.encode(display_nodes)),
                    )

                # Check excluding last message, middle message, and None
                for exclude in (
                    f"m_{total}_{total - 1:04d}",
                    f"m_{total}_{total - 5:04d}",
                    None,
                ):
                    expected = _legacy_context_for(chat, exclude)
                    actual = generation.context_for(chat, exclude)
                    self.assertEqual(actual, expected)


if __name__ == "__main__":
    unittest.main()
