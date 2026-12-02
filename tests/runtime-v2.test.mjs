import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluate, parse, resolveTemplate, newBudget } from "../src/expr.js";
import {
  compileIR,
  computeEnv,
  encodeInstanceId,
  evaluateTree,
  executeAction,
  resolveTurnSubmission,
} from "../src/runtime-core.js";

const { nodes, expectations: expected } = JSON.parse(
  readFileSync(new URL("./fixtures/dsl-v2-golden.json", import.meta.url)),
);
const ir = compileIR(nodes);
const flatten = (roots) => roots.flatMap((n) => [n, ...flatten(n.children)]);
const run = (source, env = {}) => evaluate(parse(source), env);

test("golden declarations, ordered derivations, transparent expansion and delayed events", () => {
  assert.equal(ir.version, expected.version);
  assert.deepEqual([...ir.writableKeys], expected.writableKeys);
  assert.deepEqual([...ir.computedKeys], expected.computedKeys);
  const view = evaluateTree({ nodes });
  assert.deepEqual(view.diagnostics, []);
  for (const [k, v] of Object.entries(expected.initialComputed))
    assert.equal(view.computed[k], v);
  assert.deepEqual(view.computed.visibleSensors, ir.stateDecls.sensors);
  const all = flatten(view.roots);
  assert.deepEqual(
    all.find((n) => n.id === "list_stack").children.map((n) => n.id),
    expected.initialLoopCardIds,
  );
  assert.equal(
    all.find((n) => n.id === "sensor_slider::s1").props.on.change.patch
      .temperature,
    "{{$value}}",
  );
  assert.ok(!all.some((n) => ["each", "group"].includes(n.type)));
  const empty = evaluateTree({ nodes, state: { sensors: [] } });
  assert.ok(empty.roots[0].children.some((n) => n.id === "empty_text"));
});

for (const c of expected.actionCases)
  test(c.name, () => {
    const r = executeAction({ nodes, ...c, state: c.initialStateOverride });
    assert.equal(r.ok, c.expectOk, r.error);
    if (!r.ok) {
      assert.equal(r.patch, null);
      assert.deepEqual(r.hostOps, []);
      return;
    }
    if (c.expectHostOps) assert.deepEqual(r.hostOps, c.expectHostOps);
    if (c.expectPatchKeys)
      assert.deepEqual(Object.keys(r.patch), c.expectPatchKeys);
    if (c.expectSensorTemp) {
      assert.equal(
        r.patch.sensors.find((row) => row.id === c.expectSensorTemp.id)
          .temperature,
        c.expectSensorTemp.temperature,
      );
      assert.equal(
        computeEnv(ir, r.nextState).computed.alertCount,
        c.expectAlertCount,
      );
    }
    if (c.expectAddedName) {
      assert.equal(r.patch.sensors.at(-1).name, c.expectAddedName);
      assert.equal(r.patch.draftName, c.expectDraftCleared);
    }
  });

for (const c of expected.formSubmissionCases)
  test(c.name, () => {
    const r = resolveTurnSubmission({
      nodes,
      ...c,
      state: c.initialStateOverride,
    });
    if (c.expectError) assert.ok(r.error);
    else assert.deepEqual(r, { text: c.expectText });
  });

function act(actions, state) {
  const button = {
    id: "transaction",
    type: "button",
    props: { on: { click: actions } },
  };
  return executeAction({
    nodes: [...nodes, button],
    templateId: button.id,
    state,
  });
}
test("atomic failures discard earlier state and host effects", () => {
  for (const tail of [
    { op: "set", target: "alertCount", value: 0 },
    { op: "toggle", target: "undeclared" },
    { op: "set", target: "threshold", value: "{{missing}}" },
    { op: "openUrl", url: "javascript:0" },
    { op: "toast", text: "x".repeat(64001) },
    Array.from({ length: 65 }, () => ({ op: "toast", text: "x" })),
    [
      { op: "send", message: "one" },
      { op: "send", message: "two" },
    ],
  ]) {
    const state = { threshold: 65 };
    const r = act(
      [
        { op: "set", target: "threshold", value: 1 },
        { op: "copy", text: "x" },
      ].concat(tail),
      state,
    );
    assert.equal(r.ok, false);
    assert.equal(r.patch, null);
    assert.deepEqual(r.hostOps, []);
    assert.deepEqual(state, { threshold: 65 });
  }
});
test("later steps read derived values from the draft, then reset", () => {
  const r = act([
    { op: "set", target: "threshold", value: 20 },
    { op: "toast", text: "{{alertCount}}" },
    { op: "reset", targets: ["threshold"] },
  ]);
  assert.deepEqual(r.hostOps, [{ op: "toast", text: "3" }]);
  assert.equal(r.patch.threshold, 60);
});
test("duplicate interactive keys and hidden ancestors cannot be activated", () => {
  const state = { sensors: Array(2).fill(ir.stateDecls.sensors[0]) };
  const view = evaluateTree({ nodes, state });
  assert.ok(view.diagnostics.some((d) => d.level === "error"));
  assert.equal(
    flatten(view.roots).filter((n) => n.templateId === "sensor_card").length,
    1,
  );
  assert.equal(
    executeAction({ nodes, state, instanceId: "sensor_delete_btn::s1" }).ok,
    false,
  );
  const hidden = nodes.map((n) =>
    n.id === "list_stack" ? { ...n, when: false } : n,
  );
  assert.ok(
    resolveTurnSubmission({ nodes: hidden, sourceId: "sensor_form::s1" }).error,
  );
  assert.equal(
    executeAction({ nodes: hidden, instanceId: "sensor_delete_btn::s1" }).ok,
    false,
  );
  assert.equal(encodeInstanceId("x", ["a/b", "a::b"]), "x::a%2Fb/a%3A%3Ab");
});
test("restricted expressions, lexical arrows and single-pass templates", () => {
  assert.equal(run("'Math.sin(x)'"), "Math.sin(x)");
  assert.equal(run("Math.sin(0)"), 0);
  assert.equal(run("2^3^2"), 512);
  assert.deepEqual(run("filter([2,3], (s, i) => s-i === 2)"), [2, 3]);
  assert.equal(run("count([1,2], x => x > 1) + x", { x: 5 }), 6);
  assert.equal(run("null.x"), undefined);
  assert.equal(run("'abc'[1]"), "b");
  assert.equal(run("false && missing"), false);
  for (const s of [
    "uid()",
    "a.x()",
    "a['constructor']",
    "a => a",
    "filter([], a => {a})",
    "x = 1",
  ])
    assert.throws(() => run(s, { a: {} }));
  assert.equal(resolveTemplate("{{s}}", { s: "{{x}}\n中文" }), "{{x}}\n中文");
  assert.throws(() =>
    resolveTemplate("{{1+1}}", {}, { budget: { ...newBudget(), maxSteps: 2 } }),
  );
  assert.ok(
    evaluateTree({
      nodes: [{ type: "text", id: "x", props: { text: "{{uid()}}" } }],
    }).diagnostics.length,
  );
});
test("v1 controls, aliases and plot keep their defaults and sampled points", () => {
  const result = evaluateTree({
    nodes: [
      { id: "d", type: "date-picker", props: {} },
      { id: "c", type: "countdown", props: { seconds: 10 } },
      { id: "p", type: "plot", props: { series: [{ expr: "x+t" }] } },
    ],
    playing: "p",
    time: 2,
  });
  assert.equal(result.version, 1);
  assert.equal(result.defaults.d, "");
  assert.equal(result.defaults.c.remainingMs, 10000);
  const points = result.roots[2].props.series[0].points;
  assert.equal(points.length, 221);
  assert.deepEqual(points.at(-1), [1, 3]);
});
test("shared AST budget rolls back an expensive collection predicate", () => {
  const result = act(
    [
      { op: "set", target: "draftName", value: "edited" },
      { op: "toast", text: "queued" },
      {
        op: "set",
        target: "threshold",
        value:
          "{{count(sensors, s => count(sensors, t => t.id !== s.id) > 0)}}",
      },
    ],
    {
      sensors: Array.from({ length: 150 }, (_, id) => ({
        id,
        temperature: 20,
      })),
    },
  );
  assert.match(result.error, /预算/);
  assert.deepEqual(result.hostOps, []);
  assert.equal(result.patch, null);
});

test("read-only loops recover duplicate keys, cap rows and stop at the node budget", () => {
  const rows = Array.from({ length: 105 }, (_, i) => ({ id: i === 2 ? 1 : i }));
  const loop = {
    id: "rows",
    type: "each",
    props: { in: "{{rows}}", as: "row", key: "{{row.id}}" },
  };
  const leaf = {
    id: "leaf",
    parent: "rows",
    type: "text",
    props: { text: "{{row.id}}" },
  };
  const result = evaluateTree({ nodes: [loop, leaf], state: { rows } });
  assert.equal(result.roots.length, 100);
  assert.equal(result.roots[2].id, "leaf::__idx_2");
  assert.ok(result.diagnostics.every((d) => d.level === "warning"));
  const more = Array.from({ length: 8 }, (_, i) => ({
    ...leaf,
    id: "leaf" + i,
  }));
  const capped = evaluateTree({ nodes: [loop, ...more], state: { rows } });
  assert.ok(capped.roots.length <= 600);
  assert.ok(capped.diagnostics.some((d) => d.message.includes("600")));
});

test("metadata children stay out of the tree and explicit defaults override declarations", () => {
  const local = [
    { type: "state", id: "data", props: { name: "x", initial: 5 } },
    {
      type: "computed",
      id: "derived",
      props: { values: { x: "{{99}}", a: "{{x+1}}", b: "{{a+1}}" } },
    },
    { type: "input", id: "input", props: { bind: "x", default: 7 } },
    { type: "text", id: "orphan", parent: "data" },
  ];
  const view = evaluateTree({ nodes: local, state: { x: 10 } });
  assert.equal(view.defaults.x, 7);
  assert.equal(view.computed.b, 12);
  assert.ok(!Object.hasOwn(view.computed, "x"));
  assert.deepEqual(
    view.roots.map((n) => n.id),
    ["input"],
  );
  assert.equal(view.diagnostics.length, 2);
});
