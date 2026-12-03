import test from "node:test";
import assert from "node:assert/strict";
import { compileIR, executeLifecycleActions } from "../src/runtime-core.js";
import { createLifecycleScheduler } from "../src/scheduler.js";
import { createToolBroker } from "../src/tool-broker.js";
import { runHostOps } from "../src/host-actions.js";

function clock() {
  let time = 0, seq = 0;
  const tasks = new Map();
  function schedule(fn, ms, interval) {
    tasks.set(++seq, { fn, at: time + ms, interval });
    return seq;
  }
  return {
    now: () => time, tasks,
    setTimeout: (fn, ms) => schedule(fn, ms, 0), clearTimeout: id => tasks.delete(id),
    setInterval: (fn, ms) => schedule(fn, ms, ms), clearInterval: id => tasks.delete(id),
    tick(ms) {
      const end = time + ms;
      for (;;) {
        const entry = [...tasks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > end) break;
        const [id, task] = entry;
        time = task.at;
        if (task.interval) task.at += task.interval;
        else tasks.delete(id);
        task.fn();
      }
      time = end;
    },
  };
}
const set = (target, value) => ({ op: "set", target, value });
const tick = { id: "tick", intervalMs: 50, when: "{{running}}", do: set("x", "{{x+1}}") };
const tool = { op: "callTool", tool: "dataset_query", resultTarget: "x" };
const toast = { op: "toast", text: "finished" };
const defaults = { x: 0, running: true, other: 0 };
function setup(lifecycle, options) {
  const time = clock(), persisted = [], ops = [], diagnostics = [];
  const nodes = [
    { type: "state", props: { values: defaults } },
    { type: "lifecycle", props: lifecycle, id: "life" },
  ];
  const s = createLifecycleScheduler({
    ...time, onPersist: p => persisted.push(p), onHostOps: o => ops.push(...o),
    onDiagnostic: d => diagnostics.push(d), ...options,
  });
  const update = (status, id = "one", revision = 1) => s.update({ id, revision, status, nodes });
  return { s, update, time, persisted, ops, diagnostics, nodes };
}

test("metadata precedes visuals, must be unique and root-level", () => {
  const { nodes } = setup({ onMount: toast });
  const ir = compileIR(nodes);
  assert.equal(ir.version, 2);
  assert.deepEqual(ir.lifecycle, { onMount: [toast], watches: [], timers: [] });
  assert.equal(ir.visualNodes.length, 0);
  for (const bad of [[...nodes, nodes[1]], [{ type: "text", id: "x" }, nodes[1]],
    [{ ...nodes[1], parent: "x" }]]) assert.ok(compileIR(bad).diagnostics.length);
});

test("streaming never ticks and fresh completion fires once, history waits for activation", () => {
  const { s, update, time, ops } = setup({ onMount: tool, timers: [tick] });
  update("streaming"); time.tick(500);
  assert.equal(time.tasks.size, 0);
  assert.equal(ops.length, 0);
  update("done"); update("done"); time.tick(50);
  assert.equal(ops.length, 1);
  assert.equal(s.getEffectiveState().x, 1);
  for (const status of ["done", "example"]) {
    update(status, status);
    s.syncPersistedState({ x: 17 });
    time.tick(1000);
    assert.equal(ops.length, 1);
    assert.equal(s.getEffectiveState().x, 17);
    assert.equal(time.tasks.size, 0);
    s.activateTimers(); time.tick(50);
    assert.equal(s.getEffectiveState().x, 18);
  }
});

test("tick, user edit, stale tool completion, reset, and chat switch", async () => {
  const pending = Promise.withResolvers(), notices = [], chains = [];
  const broker = createToolBroker({ fetcher: () => pending.promise });
  const { s, update, time, persisted } = setup({
    onMount: [tool, toast], timers: [tick],
    watches: [{ key: "x", debounceMs: 200, do: toast }],
  }, { onHostOps: (ops, guards) => chains.push(runHostOps(ops, {
    toolBroker: broker, notice: n => notices.push(n), ...guards,
  })) });
  update("streaming"); update("done"); time.tick(50);
  s.syncPersistedState({ other: 2 });
  assert.deepEqual(s.getEffectiveState(), { x: 1, other: 2 });
  assert.deepEqual(persisted, []);
  s.applyUserPatch({ x: 10 });
  pending.resolve({ status: "success", data: 99 });
  await Promise.all(chains);
  assert.deepEqual(s.getEffectiveState(), { x: 10, other: 2 });
  assert.deepEqual(persisted, [{ x: 10 }]);
  assert.deepEqual(notices, []);
  time.tick(50);
  assert.equal(s.getEffectiveState().x, 11);
  let gen = s.mountGeneration;
  s.reset();
  assert.ok(s.isStale(gen));
  assert.equal(time.tasks.size, 0);
  assert.equal(s.getEffectiveState().x, 10);
  s.activateTimers(); time.tick(50);
  gen = s.mountGeneration;
  update("done", "two");
  assert.ok(s.isStale(gen));
  assert.deepEqual(s.getEffectiveState(), {});
  assert.equal(time.tasks.size, 0);
  s.activateTimers();
  gen = s.mountGeneration;
  update("done", "two", 2);
  assert.ok(s.isStale(gen));
  assert.equal(time.tasks.size, 0);
  s.activateTimers(); s.dispose();
  assert.equal(time.tasks.size, 0);
});

for (const policy of [undefined, "never", "always"]) test("timer persistence " + policy, () => {
  const { s, update, time, persisted } = setup({ timers: [{ ...tick, persist: policy }] });
  update("done"); s.applyUserPatch({ running: true }); time.tick(150);
  assert.equal(persisted.length, policy === "always" ? 4 : 1);
  s.applyUserPatch({ running: false });
  assert.equal(time.tasks.size, 0);
  if (!policy) assert.deepEqual(persisted.at(-1), { x: 3 });
  assert.equal(s.getEffectiveState().x, 3);
  s.reset();
  assert.equal(s.getEffectiveState().x, policy === "never" ? undefined : 3);
});

test("hidden suspends intervals and visible clamps dt even for long periods", () => {
  let hidden = false;
  const { s, update, time } = setup({ timers: [{ ...tick, intervalMs: 999999, do: set("x", "{{$dt}}") }] },
    { isDocumentHidden: () => hidden });
  update("streaming"); update("done"); hidden = true; s.visibilityChanged();
  assert.equal(time.tasks.size, 0); time.tick(90000);
  hidden = false; s.visibilityChanged(); time.tick(59999);
  assert.equal(s.getEffectiveState().x, undefined);
  time.tick(1); assert.equal(s.getEffectiveState().x, 0.25);
});

test("synchronous cascades stop after three watch actions", () => {
  const { s, update, diagnostics } = setup({ watches: [{ keys: ["x"], do: set("x", "{{$next+1}}") }] });
  update("done"); s.applyUserPatch({ x: 1 });
  assert.equal(s.getEffectiveState().x, 4);
  assert.match(diagnostics.join(" "), /3/);
});

test("debounced tool feedback trips the sliding-window breaker", async () => {
  let calls = 0;
  const chains = [];
  const broker = createToolBroker({ fetcher: async () => ({ status: "success", data: ++calls + 1 }) });
  const { s, update, time, diagnostics } = setup({ watches: [
    { key: "x", debounceMs: 10, maxPerSec: 2, do: tool },
  ] }, { onHostOps: (ops, guards) => chains.push(runHostOps(ops, { toolBroker: broker, ...guards })) });
  update("done"); s.applyUserPatch({ x: 1 });
  for (let i = 0; i < 4; i++) { time.tick(10); await Promise.all(chains); }
  assert.equal(calls, 2);
  assert.match(diagnostics.join(" "), /频率/);
  time.tick(1100); s.applyUserPatch({ x: 200 }); time.tick(10);
  assert.equal(calls, 2);
});

for (const op of ["send", "openUrl", "copy"]) test("automatic " + op + " rolls back every event source", () => {
  const actions = [set("x", 1), toast, { op: "if", test: true, then: [{ op }] }];
  for (const decl of [{ onMount: actions }, { watches: [{ key: "other", do: actions }] },
    { timers: [{ ...tick, do: actions }] }]) {
    const { s, update, time, ops, diagnostics, persisted } = setup(decl);
    update("streaming"); update("done"); s.applyUserPatch({ other: 1 }); time.tick(50);
    assert.deepEqual(ops, []);
    assert.deepEqual(persisted, [{ other: 1 }]);
    assert.equal(s.getEffectiveState().x, undefined);
    assert.match(diagnostics.join(" "), new RegExp(op));
  }
});

test("automatic scope, writable keys, protocol JSON and merged-byte limit", () => {
  const { nodes } = setup({});
  const run = (actions, state = {}, extra = {}) => executeLifecycleActions({ nodes, actions, state, extra });
  assert.equal(run(set("x", "{{$dt}}"), {}, { $dt: -1 }).patch.x, 0);
  assert.equal(run(set("x", "{{$dt}}"), {}, { $dt: 1 }).patch.x, 0.25);
  for (const res of [run(set("undeclared", 0)), run(set("x", "a".repeat(4001))),
    run(set("x", 2), { blob: "a".repeat(128000) }), run(Array(65).fill(toast))]) {
    assert.equal(res.ok, false); assert.equal(res.patch, null); assert.deepEqual(res.hostOps, []);
  }
});

test("only the last writer owns a paused timer's flush", () => {
  const { s, update, time, persisted } = setup({ timers: [
    tick, { ...tick, id: "second", when: true, persist: "never", do: set("x", 12) },
  ] });
  update("done"); s.activateTimers(); time.tick(50);
  s.applyUserPatch({ running: false });
  assert.deepEqual(persisted, [{ running: false }]);
  assert.equal(s.getEffectiveState().x, 12);
});

test("rate window expires and compares computed watch keys by value", () => {
  const { s, nodes, update, time, ops, diagnostics } = setup({
    watches: [{ keys: ["double"], maxPerSec: 1, do: { op: "toast", text: "{{$watchKey}}:{{$prev}}:{{$next}}" } }],
  });
  nodes.unshift({ type: "computed", props: { values: { double: "{{2*x}}" } } });
  update("done");
  s.applyUserPatch({ x: 1 });
  time.tick(1000);
  s.applyUserPatch({ x: 2 });
  s.syncPersistedState({ x: 2 });
  assert.deepEqual(ops.map(o => o.text), ["double:0:2", "double:2:4"]);
  assert.deepEqual(diagnostics, []);
});

test("un-debounced asynchronous completions get a new sync depth but share the rate window", async () => {
  let calls = 0;
  const broker = createToolBroker({ fetcher: async () => ({ status: "success", data: ++calls + 1 }) });
  const chains = [];
  const { s, update, diagnostics } = setup({ watches: [{ key: "x", do: tool }] },
    { onHostOps: (ops, guards) => chains.push(runHostOps(ops, { toolBroker: broker, ...guards })) });
  update("done"); s.applyUserPatch({ x: 1 });
  for (let i = 0; i < chains.length; i++) await chains[i];
  assert.equal(calls, 10);
  assert.match(diagnostics.join(" "), /频率/);
});

for (const boundary of ["reset", "switch", "retry", "dispose"]) test("pending host chain stops at " + boundary, async () => {
  const pending = Promise.withResolvers(), notices = [];
  const broker = createToolBroker({ fetcher: () => pending.promise });
  let chain;
  const { s, update, persisted } = setup({ onMount: [tool, toast] }, {
    onHostOps(ops, guards) {
      chain = runHostOps(ops, { toolBroker: broker, notice: n => notices.push(n), ...guards });
    },
  });
  update("streaming"); update("done");
  if (boundary === "switch") update("done", "two");
  else if (boundary === "retry") update("streaming", "one", 2);
  else s[boundary]();
  pending.resolve({ status: "success", data: 42 });
  assert.equal((await chain).aborted, true);
  assert.deepEqual(notices, []); assert.deepEqual(persisted, []);
});
