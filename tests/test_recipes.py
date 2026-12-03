import json
import re
import subprocess
import unittest
from pathlib import Path

from server import catalog, generation, recipes, sandbox_contract, store, tools

ROOT = Path(__file__).resolve().parent.parent

NODE_DSL_RUNNER = r"""
import { compileIR, evaluateTree, executeAction } from './src/runtime-core.js';
import { runHostOps } from './src/host-actions.js';
import { createToolBroker } from './src/tool-broker.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const recipe = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const nodes = recipe.nodes;
const assertions = recipe.assertions || {};

function collectIds(treeRoots, out = new Set()) {
  for (const node of treeRoots || []) {
    out.add(node.id);
    if (node.templateId) out.add(node.templateId);
    collectIds(node.children, out);
  }
  return out;
}

function findNode(treeRoots, id) {
  for (const node of treeRoots || []) {
    if (node.id === id || node.templateId === id) return node;
    const hit = findNode(node.children, id);
    if (hit) return hit;
  }
  return null;
}

function assertEqual(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
}

function assertApprox(actual, expected, tol, label) {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) {
    throw new Error(`${label}: expected finite number, got ${JSON.stringify(actual)}`);
  }
  if (Math.abs(actual - expected) > tol) {
    throw new Error(`${label}: expected ${expected} ± ${tol}, got ${actual}`);
  }
}

function checkExpectations(exp, state, evaluated, contextLabel) {
  if (!exp) return;
  const visible = collectIds(evaluated.roots);
  const mergedState = { ...evaluated.defaults, ...state };

  if (exp.state) {
    for (const [k, v] of Object.entries(exp.state)) {
      assertEqual(mergedState[k], v, `${contextLabel}.state.${k}`);
    }
  }
  if (exp.computed) {
    for (const [k, v] of Object.entries(exp.computed)) {
      assertEqual(evaluated.computed[k], v, `${contextLabel}.computed.${k}`);
    }
  }
  if (exp.computedApprox) {
    for (const [k, spec] of Object.entries(exp.computedApprox)) {
      assertApprox(evaluated.computed[k], spec.value, spec.tol, `${contextLabel}.computedApprox.${k}`);
    }
  }
  if (exp.visibleNodeIds) {
    for (const id of exp.visibleNodeIds) {
      if (!visible.has(id)) {
        throw new Error(`${contextLabel}: expected node ${id} to be visible`);
      }
    }
  }
  if (exp.hiddenNodeIds) {
    for (const id of exp.hiddenNodeIds) {
      if (visible.has(id)) {
        throw new Error(`${contextLabel}: expected node ${id} to be hidden`);
      }
    }
  }
  if (exp.rowChecks) {
    for (const rc of exp.rowChecks) {
      const arr = mergedState[rc.array];
      if (!Array.isArray(arr)) throw new Error(`${contextLabel}: ${rc.array} is not an array`);
      const row = arr.find((item) => item && item.id === rc.id);
      if (!row) throw new Error(`${contextLabel}: missing row ${rc.id} in ${rc.array}`);
      for (const [fk, fv] of Object.entries(rc.fields || {})) {
        assertEqual(row[fk], fv, `${contextLabel}.row(${rc.id}).${fk}`);
      }
    }
  }
  if (exp.lastRow) {
    const lr = exp.lastRow;
    const arr = mergedState[lr.array];
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error(`${contextLabel}: ${lr.array} is empty`);
    }
    const row = arr[arr.length - 1];
    if (lr.idPrefix && (typeof row.id !== 'string' || !row.id.startsWith(lr.idPrefix))) {
      throw new Error(`${contextLabel}: last row id ${JSON.stringify(row.id)} missing prefix ${lr.idPrefix}`);
    }
    for (const [fk, fv] of Object.entries(lr.fields || {})) {
      assertEqual(row[fk], fv, `${contextLabel}.lastRow.${fk}`);
    }
    for (const [fk, spec] of Object.entries(lr.approxFields || {})) {
      assertApprox(row[fk], spec.value, spec.tol, `${contextLabel}.lastRow.${fk}`);
    }
  }
}

const ir = compileIR(nodes);
if (ir.version !== 2) throw new Error(`Expected protocolVersion 2, got ${ir.version}`);
if (ir.diagnostics.length > 0) {
  throw new Error(`compileIR diagnostics: ${JSON.stringify(ir.diagnostics)}`);
}
if (assertions.requiredWritableTargets) {
  for (const key of assertions.requiredWritableTargets) {
    if (!ir.writableKeys.has(key)) {
      throw new Error(`Expected writable key ${key} in ir.writableKeys`);
    }
  }
}

let state = { ...(assertions.initialState || {}) };
let evaluated = evaluateTree({ nodes, state });
if (evaluated.diagnostics.length > 0) {
  throw new Error(`Initial evaluateTree diagnostics: ${JSON.stringify(evaluated.diagnostics)}`);
}
checkExpectations(assertions.initialExpected, state, evaluated, 'initial');

for (const step of assertions.steps || []) {
  const merged = { ...evaluated.defaults, ...state };
  const resolvedChain = (step.keyChain || []).map((k) => {
    if (typeof k === 'string' && k.startsWith('$lastAddedId:')) {
      const arrKey = k.slice('$lastAddedId:'.length);
      const arr = merged[arrKey];
      if (!Array.isArray(arr) || !arr.length) {
        throw new Error(`${step.name}: cannot resolve ${k} from empty array`);
      }
      return arr[arr.length - 1].id;
    }
    return k;
  });

  const res = executeAction({
    nodes,
    state,
    templateId: step.templateId,
    keyChain: resolvedChain,
    event: step.event,
    value: step.value,
  });
  const expectOk = step.expect?.ok ?? true;
  if (res.ok !== expectOk) {
    throw new Error(`${step.name}: executeAction ok=${res.ok}, error=${res.error}`);
  }
  if (res.ok) {
    state = { ...res.nextState };
  }

  if (step.toolMockResponse && res.hostOps && res.hostOps.length > 0) {
    const broker = createToolBroker({
      async fetcher() {
        return step.toolMockResponse;
      },
    });
    const sent = [];
    const notices = [];
    await runHostOps(res.hostOps, {
      toolBroker: broker,
      commitState: (patch) => {
        state = { ...state, ...patch };
      },
      sendMessage: async (m) => { sent.push(m); },
      notice: (n) => { notices.push(n); },
      clipboard: { writeText: async () => {} },
      openWindow: () => true,
    });
  }

  evaluated = evaluateTree({ nodes, state });
  if (evaluated.diagnostics.length > 0) {
    throw new Error(`${step.name}: evaluateTree diagnostics: ${JSON.stringify(evaluated.diagnostics)}`);
  }
  checkExpectations(step.expect, state, evaluated, step.name);
}

// Verify SVG node in physics-svg resolved all {{...}} templates cleanly
if (recipe.id === 'physics-svg') {
  const svgNode = findNode(evaluated.roots, 'traj_svg');
  if (!svgNode || !svgNode.props || typeof svgNode.props.markup !== 'string') {
    throw new Error('physics-svg: missing traj_svg node');
  }
  if (svgNode.props.markup.includes('{{')) {
    throw new Error(`physics-svg: unresolved template in SVG markup: ${svgNode.props.markup}`);
  }
}

// Execute superseded out-of-order callTool -> send chain test if declared
if (assertions.supersededChainTest) {
  const sc = assertions.supersededChainTest;
  const res1 = executeAction({
    nodes,
    state: sc.firstState,
    templateId: sc.templateId,
    event: sc.event,
  });
  const res2 = executeAction({
    nodes,
    state: sc.secondState,
    templateId: sc.templateId,
    event: sc.event,
  });
  if (!res1.ok || !res2.ok) {
    throw new Error(`supersededChainTest: executeAction failed (${res1.error || res2.error})`);
  }
  const resolvers = [];
  const broker = createToolBroker({
    fetcher(payload) {
      return new Promise((resolve) => resolvers.push({ payload, resolve }));
    },
  });
  let committed = {};
  const sentMessages = [];
  const env = {
    toolBroker: broker,
    commitState: (patch) => {
      committed = { ...committed, ...patch };
    },
    sendMessage: async (msg) => {
      sentMessages.push(msg);
    },
    notice: () => {},
    clipboard: { writeText: async () => {} },
    openWindow: () => true,
  };

  const p1 = runHostOps(res1.hostOps, env);
  const p2 = runHostOps(res2.hostOps, env);

  // Resolve out-of-order: second finishes first, then first finishes late
  resolvers[1].resolve(sc.secondResponse);
  await p2;
  resolvers[0].resolve(sc.firstResponse);
  const outcome1 = await p1;

  if (sc.expect.firstAborted && outcome1?.aborted !== true) {
    throw new Error(`supersededChainTest: expected first chain aborted=true, got ${JSON.stringify(outcome1)}`);
  }
  if (sc.expect.firstAbortReason && outcome1?.reason !== sc.expect.firstAbortReason) {
    throw new Error(`supersededChainTest: expected reason=${sc.expect.firstAbortReason}, got ${outcome1?.reason}`);
  }
  assertEqual(sentMessages, sc.expect.sentMessages, 'supersededChainTest.sentMessages');
  assertEqual(committed.convertResult, sc.expect.finalResult, 'supersededChainTest.finalResult');
  assertEqual(committed.convertStatus, sc.expect.finalStatus, 'supersededChainTest.finalStatus');
}

console.log(JSON.stringify({ ok: true, id: recipe.id, stepsRun: (assertions.steps || []).length }));
"""

NODE_SANDBOX_RUNNER = r"""
import vm from 'node:vm';
import { compileIR, evaluateTree } from './src/runtime-core.js';
import { sandboxSourceHash } from './src/sandbox-contract.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const recipe = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const nodes = recipe.nodes;
const simNode = nodes.find((n) => n.type === 'sandbox-app');
if (!simNode) throw new Error('Missing sandbox-app node');

// 1. Compile-only check with vm.Script (never execute!)
new vm.Script(simNode.props.js || '', { filename: `${simNode.id}.js` });

// 2. Runtime evaluation & literal pass-through check
const ir = compileIR(nodes);
if (ir.version !== 2) throw new Error(`Expected protocolVersion 2, got ${ir.version}`);
if (ir.diagnostics.length > 0) {
  throw new Error(`compileIR diagnostics: ${JSON.stringify(ir.diagnostics)}`);
}
const evaluated = evaluateTree({ nodes, state: {} });
if (evaluated.diagnostics.length > 0) {
  throw new Error(`evaluateTree diagnostics: ${JSON.stringify(evaluated.diagnostics)}`);
}
const rendered = evaluated.roots.find((n) => n.type === 'sandbox-app');
if (!rendered) throw new Error('sandbox-app missing from evaluated roots');
if (rendered.props.html !== simNode.props.html) {
  throw new Error('html was modified instead of literal pass-through');
}
if (rendered.props.css !== simNode.props.css) {
  throw new Error('css was modified instead of literal pass-through');
}
if (rendered.props.js !== simNode.props.js) {
  throw new Error('js was modified instead of literal pass-through');
}
if (JSON.stringify(rendered.props.initialState) !== JSON.stringify(simNode.props.initialState)) {
  throw new Error('initialState mismatch after evaluateTree');
}
if (JSON.stringify(evaluated.defaults[simNode.props.bind]) !== JSON.stringify(simNode.props.initialState)) {
  throw new Error('defaults[bind] mismatch');
}

const hash = sandboxSourceHash(simNode);
console.log(JSON.stringify({
  ok: true,
  id: recipe.id,
  hash,
  writableKeys: [...ir.writableKeys],
  htmlHasSentinel: rendered.props.html.includes('{{literal}}'),
  jsHasSentinel: rendered.props.js.includes('{{literal}}'),
}));
"""

EXTERNAL_URL_PATTERNS = (
    r"https?://",
    r"//[a-z0-9.-]+\.[a-z]{2,}",
    r"<script[^>]+src\s*=",
    r"<link[^>]+href\s*=",
    r"@import\b",
    r"\bfetch\s*\(",
    r"\bXMLHttpRequest\b",
    r"\bWebSocket\b",
)


class GuideAndRoutingTests(unittest.TestCase):
    def test_guide_structure_and_required_rules(self):
        guide = recipes.load_guide()
        self.assertEqual(guide["id"], "authoring")
        self.assertIn("dslV2", guide["dualTrack"])
        self.assertIn("sandboxApp", guide["dualTrack"])

        controls = {entry["control"] for entry in guide["controlMatrix"]}
        self.assertTrue(
            {"slider", "number", "input", "select", "segments", "toggle", "list", "countdown"}
            <= controls
        )

        self.assertIn("surface", guide["darkThemeAndHierarchy"])
        self.assertIn("svg", guide["darkThemeAndHierarchy"])
        self.assertIn("buttons", guide["darkThemeAndHierarchy"])
        self.assertIn("tones", guide["darkThemeAndHierarchy"])

        anti_ids = {item["id"] for item in guide["antiPatterns"]}
        self.assertTrue(
            {
                "no_computed_shadow",
                "no_index_key_in_writable_each",
                "no_uid_in_render",
                "no_external_cdn_in_sandbox",
                "sandbox_capabilities_v1",
            }
            <= anti_ids
        )

    def test_all_six_recipes_present_with_required_fields(self):
        loaded = recipes.load_recipes()
        expected_ids = {
            "monitor-crud",
            "physics-svg",
            "study-cards",
            "budget-planner",
            "tool-workbench",
            "canvas-simulator",
        }
        self.assertEqual(set(loaded.keys()), expected_ids)
        for rid, rec in loaded.items():
            with self.subTest(recipe=rid):
                for field in ("id", "title", "track", "keywords", "summary", "tips", "nodes", "assertions"):
                    self.assertIn(field, rec)
                self.assertIn(rec["track"], ("dsl-v2", "sandbox-app"))
                self.assertTrue(any(ord(ch) > 127 for kw in rec["keywords"] for ch in kw))
                self.assertTrue(any(kw.isascii() for kw in rec["keywords"]))
                self.assertTrue(rec["tips"])
                self.assertTrue(rec["nodes"])

    def test_plain_chat_and_casual_qa_return_zero_chars(self):
        casual_prompts = [
            "",
            "   ",
            "你好",
            "hi there",
            "解释光合作用",
            "Summarize this information",
            "什么是量子纠缠？",
            "什么是预算赤字？",
            "解释一下弹性碰撞是什么",
            "Explain what a flashcard is",
            "Explain what a sensor monitor is",
            "帮我润色这段邮件",
            "今天北京天气怎么样",
            "What is the capital of France?",
            "写一首关于秋天的五言绝句",
        ]
        for prompt in casual_prompts:
            with self.subTest(prompt=prompt):
                self.assertEqual(recipes.select_guidance(prompt), "")
                self.assertEqual(catalog.select_guidance(prompt), "")
        # Also verify instructions() stays clean for casual prompts
        for prompt in ("解释光合作用", "Summarize this information"):
            text = catalog.instructions(catalog.initial_names(prompt), prompt=prompt)
            self.assertNotIn(catalog.DYNAMIC, text)
            self.assertNotIn("[Authoring Guidance", text)

    def test_six_domain_prompts_route_to_exact_top1_recipe_and_respect_max_chars(self):
        cases = [
            ("monitor-crud", "做一个机房传感器监控台，支持阈值告警筛选和增删设备"),
            ("monitor-crud", "Build a sensor monitoring CRUD dashboard with threshold filter"),
            ("physics-svg", "做一个斜抛运动物理实验，可调初速度和仰角并画出 SVG 轨迹和试射记录"),
            ("physics-svg", "Create a projectile motion simulator with v0, launch angle, and trajectory SVG"),
            ("study-cards", "帮我做一套交互式记忆闪卡复习工具，支持翻转和标记已掌握"),
            ("study-cards", "Make interactive study flashcards with flip toggle and mastery progress"),
            ("budget-planner", "做一个 4 人旅行预算规划器，计算人均费用并在超支时提醒"),
            ("budget-planner", "Build a trip budget planner with per-person cost and over-budget warning"),
            ("tool-workbench", "做一个单位换算工具工作台，调用 unit_convert 并支持换算后追问"),
            ("tool-workbench", "Build a unit conversion tool workbench using callTool unit_convert"),
            ("canvas-simulator", "做一个离线 2D Canvas 弹性碰撞粒子模拟器"),
            ("canvas-simulator", "Build an offline 2D canvas elastic collision particle simulator"),
        ]
        for expected_id, prompt in cases:
            with self.subTest(expected=expected_id, prompt=prompt):
                matched, score = recipes.match_recipe(prompt)
                self.assertIsNotNone(matched, f"Expected match for {prompt!r}")
                self.assertEqual(matched["id"], expected_id)
                self.assertGreaterEqual(score, recipes.MIN_MATCH_SCORE)

                guidance = catalog.select_guidance(prompt, max_chars=2800)
                self.assertIn(f"recipe:{expected_id}", guidance)
                self.assertLessEqual(len(guidance), 2800)

                tight = catalog.select_guidance(prompt, max_chars=500)
                self.assertTrue(tight)
                self.assertIn(f"recipe:{expected_id}", tight)
                self.assertLessEqual(len(tight), 500)

        self.assertEqual(recipes.select_guidance("做一个传感器监控台", max_chars=0), "")

    def test_catalog_groups_routes_expand_lookup_and_instructions(self):
        self.assertEqual(catalog.GROUPS["sandbox"], ["sandbox-app"])
        self.assertIn("sandbox", catalog.initial_names("做一个 2D Canvas 弹性碰撞画布"))
        self.assertIn("sandbox", catalog.initial_names("Build a freehand drawing board mini-game"))
        self.assertNotIn("sandbox", catalog.initial_names("解释光合作用"))

        # Lookup upgrades
        sb_doc = catalog.lookup("sandbox")
        self.assertIn("sandbox-app:", sb_doc)
        self.assertIn("state", sb_doc)
        self.assertIn("resize", sb_doc)

        guide_doc = catalog.lookup("guide:authoring")
        self.assertIn("Forma GenUI Authoring Guide", guide_doc)
        self.assertIn("no_computed_shadow", guide_doc)
        self.assertIn("no_external_cdn_in_sandbox", guide_doc)

        rec_doc = catalog.lookup("recipe:monitor-crud")
        self.assertIn("recipe:monitor-crud", rec_doc)
        self.assertIn("sensor_loop", rec_doc)

        idx_doc = catalog.lookup("recipes")
        for rid in recipes.list_recipe_ids():
            self.assertIn(f"recipe:{rid}", idx_doc)

        # Backwards-compatible component & family lookups
        slider_doc = catalog.lookup("slider")
        self.assertIn("slider:", slider_doc)
        self.assertEqual(catalog.lookup("recipe:nonexistent"), "")
        self.assertEqual(catalog.lookup("unknown_xyz"), "")

        # expand() + instructions() integration used by generation.py
        expanded = catalog.expand(["sandbox", "guide:authoring", "recipe:physics-svg", "recipes"])
        self.assertEqual(
            expanded,
            ["sandbox-app", "guide:authoring", "recipe:physics-svg", "recipes"],
        )
        inst = catalog.instructions(expanded)
        self.assertIn("sandbox-app:", inst)
        self.assertIn("Forma GenUI Authoring Guide", inst)
        self.assertIn("recipe:physics-svg", inst)
        self.assertIn("[Available Guides & Recipes]", inst)

        # Preserve existing invariant: bare instructions([]) does not inject dynamic byId docs
        self.assertNotIn("byId", catalog.instructions([]))


class RecipeExecutableAssertionsTests(unittest.TestCase):
    def test_all_six_recipes_pass_server_parent_first_and_schema_validation(self):
        for rid, rec in recipes.load_recipes().items():
            with self.subTest(recipe=rid):
                nodes = rec["nodes"]
                self.assertEqual(store.detect_protocol_version(nodes), 2)
                parents = {"root": 0}
                meta_ids = set()
                declared = set()
                seen_visual = False
                for node in nodes:
                    ident = node["id"]
                    parent = node["parent"]
                    kind = node["type"]
                    props = dict(node["props"])
                    self.assertIn(kind, catalog.COMPONENTS)
                    self.assertRegex(ident, store.KEY)
                    self.assertNotIn(ident, meta_ids)
                    self.assertNotIn(ident, parents)
                    self.assertIn(parent, parents)
                    self.assertLess(parents[parent], 12, f"{rid}: parent {parent} exceeds 12 children")

                    encoded = store.encode(props)
                    if kind == "sandbox-app":
                        self.assertLessEqual(
                            len(encoded.encode("utf-8")),
                            sandbox_contract.SANDBOX_MAX_PROPS_BYTES,
                        )
                    else:
                        self.assertLessEqual(len(encoded), 24000)

                    if kind in store.META:
                        self.assertFalse(seen_visual, f"{rid}: meta node {ident} after visual")
                        self.assertEqual(parent, "root")
                        meta_ids.add(ident)
                    else:
                        seen_visual = True
                        parents[parent] += 1
                        parents[ident] = 0

                    err = generation.normalize_control(kind, props, declared)
                    self.assertIsNone(err, f"{rid}: normalize_control failed on {ident}: {err}")

    def test_five_dsl_v2_recipes_pass_executable_behavioral_assertions(self):
        dsl_ids = (
            "monitor-crud",
            "physics-svg",
            "study-cards",
            "budget-planner",
            "tool-workbench",
        )
        registry = tools.create_default_registry()
        for rid in dsl_ids:
            with self.subTest(recipe=rid):
                rec = recipes.get_recipe(rid)
                self.assertIsNotNone(rec)
                self.assertEqual(rec["track"], "dsl-v2")

                # Verify tool registration & real tool execution for tool-workbench
                for tool_name in rec["assertions"].get("requiredRegisteredTools", ()):
                    spec = registry.get(tool_name)
                    self.assertEqual(spec.name, tool_name)
                if rid == "tool-workbench":
                    res = tools.unit_convert({"value": 25, "from": "C", "to": "F"})
                    self.assertAlmostEqual(res["value"], 77.0, places=4)
                    self.assertEqual(res["unit"], "F")

                proc = subprocess.run(
                    ["node", "--input-type=module", "-e", NODE_DSL_RUNNER],
                    input=json.dumps(rec, ensure_ascii=False),
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    check=False,
                )
                self.assertEqual(
                    proc.returncode,
                    0,
                    f"Recipe {rid} behavioral assertions failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}",
                )
                payload = json.loads(proc.stdout.strip())
                self.assertTrue(payload["ok"])
                self.assertEqual(payload["id"], rid)
                self.assertGreater(payload["stepsRun"], 0)

    def test_canvas_simulator_sandbox_compile_offline_literal_and_hash(self):
        rec = recipes.get_recipe("canvas-simulator")
        self.assertIsNotNone(rec)
        self.assertEqual(rec["track"], "sandbox-app")
        sim_node = next(n for n in rec["nodes"] if n["type"] == "sandbox-app")
        props = sim_node["props"]

        # Contract checks: capabilities, bind, size, literal sentinel
        self.assertEqual(props["capabilities"], ["state", "resize"])
        self.assertEqual(props["bind"], "simState")
        self.assertIn("{{literal}}", props["html"])
        self.assertIn("{{literal}}", props["js"])
        self.assertLessEqual(
            len(store.encode(props).encode("utf-8")),
            sandbox_contract.SANDBOX_MAX_PROPS_BYTES,
        )

        # Static external-URL / network scan across html, css, js
        for field in ("html", "css", "js"):
            content = props.get(field, "")
            for pattern in EXTERNAL_URL_PATTERNS:
                self.assertIsNone(
                    re.search(pattern, content, re.I),
                    f"canvas-simulator {field} matched forbidden pattern {pattern!r}",
                )

        # Node vm.Script compile-only + runtime-core literal pass-through + JS hash
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", NODE_SANDBOX_RUNNER],
            input=json.dumps(rec, ensure_ascii=False),
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            f"canvas-simulator Node verification failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}",
        )
        out = json.loads(proc.stdout.strip())
        self.assertTrue(out["ok"])
        self.assertTrue(out["htmlHasSentinel"])
        self.assertTrue(out["jsHasSentinel"])
        self.assertEqual(out["writableKeys"], ["simState"])

        # Cross-language sandbox_source_hash exact equality
        py_hash = sandbox_contract.sandbox_source_hash(sim_node)
        self.assertEqual(py_hash, out["hash"])


if __name__ == "__main__":
    unittest.main()
