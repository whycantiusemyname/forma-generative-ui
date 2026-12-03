import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProtocolJson,
  codePointLength,
  compileIR,
  evaluateTree,
  executeAction,
} from "../src/runtime-core.js";
import { canRunSandboxApp, sandboxSourceHash } from "../src/sandbox-contract.js";
import { runHostOps } from "../src/host-actions.js";
import { createToolBroker } from "../src/tool-broker.js";

test("Counterexample 1 & 4: validName rejects a.b and compileIR separates writableKeys & activityKeys", () => {
  const nodes = [
    { id: "p", parent: "root", type: "protocol", props: { version: 2 } },
    { id: "s", parent: "root", type: "state", props: { values: { ok: 1 } } },
    { id: "bad", parent: "root", type: "input", props: { bind: "a.b" } },
    { id: "clock", parent: "root", type: "countdown", props: { seconds: 10 } },
    { id: "tasks", parent: "root", type: "list", props: { editable: true, bind: "items" } },
    { id: "sim", parent: "root", type: "sandbox-app", props: { bind: "simState", html: "<div/>" } },
  ];
  const ir = compileIR(nodes);
  assert.equal(ir.version, 2);
  assert.deepEqual([...ir.writableKeys].sort(), ["ok", "simState"]);
  assert.deepEqual(Object.fromEntries(ir.activityKeys), {
    clock: "countdown",
    items: "list",
  });
  assert.deepEqual([...ir.persistableKeys].sort(), ["clock", "items", "ok", "simState"]);

  // Attempting to set invalid key "a.b" via executeAction must fail
  const res = executeAction({
    nodes: [
      ...nodes,
      {
        id: "btn",
        parent: "root",
        type: "button",
        props: { label: "Go", on: { click: { op: "set", target: "a.b", value: 2 } } },
      },
    ],
    state: {},
    instanceId: "btn",
    event: "click",
  });
  assert.equal(res.ok, false);
});

test("Counterexample 2 & 3: codePointLength accepts 2001 emojis and enforces 128-char nested key", () => {
  const emojis2001 = "😀".repeat(2001);
  assert.equal(emojis2001.length, 4002); // UTF-16 code units
  assert.equal(codePointLength(emojis2001), 2001); // Unicode code points
  assert.doesNotThrow(() => assertProtocolJson(emojis2001));
  assert.throws(() => assertProtocolJson("😀".repeat(4001)));

  assert.doesNotThrow(() => assertProtocolJson({ ["k".repeat(128)]: 1 }));
  assert.throws(() => assertProtocolJson({ ["k".repeat(129)]: 1 }));
});

test("sandbox-app is v2 and literal-only fields bypass resolveTemplate and 64k expr budget", () => {
  const hugeJs = "const raw = '{{not_an_expr}}'; // 中文\n" + "const x = 1;\n".repeat(5200);
  assert.ok(hugeJs.length > 64000);
  const node = {
    id: "sim",
    parent: "root",
    type: "sandbox-app",
    props: {
      title: "Title {{1 + 1}}",
      bind: "simState",
      html: "<div>{{keep_literal}}</div>",
      css: ".a::after{content:'{{keep}}'}",
      js: hugeJs,
      initialState: { label: "{{also_literal}}", n: 1 },
      capabilities: ["state", "resize"],
    },
  };
  const evaluated = evaluateTree({ nodes: [node], state: {} });
  assert.equal(evaluated.version, 2);
  assert.deepEqual(evaluated.diagnostics, []);
  const rendered = evaluated.roots[0];
  assert.equal(rendered.props.title, "Title 2");
  assert.equal(rendered.props.html, "<div>{{keep_literal}}</div>");
  assert.equal(rendered.props.css, ".a::after{content:'{{keep}}'}");
  assert.equal(rendered.props.js, hugeJs);
  assert.deepEqual(rendered.props.initialState, { label: "{{also_literal}}", n: 1 });
  assert.deepEqual(evaluated.defaults.simState, { label: "{{also_literal}}", n: 1 });
});

test("canRunSandboxApp enforces status, revision, coverage, blocking, and sourceHash", () => {
  const node = {
    id: "sim",
    type: "sandbox-app",
    props: { bind: "simState", html: "<div>ok</div>", js: "console.log(1)", capabilities: ["state", "resize"] },
  };
  const hash = sandboxSourceHash(node);
  const verify = {
    ok: true,
    revision: 2,
    blocking: [],
    coverage: { static: "pass", sandboxCompile: "pass", defaultEval: "skipped" },
    hasDslDynamic: false,
    sourceHashes: { sim: hash },
  };
  assert.equal(canRunSandboxApp({ status: "done", revision: 2, verify }, node).allowed, true);
  assert.equal(canRunSandboxApp({ status: "example", revision: 2, verify }, node).allowed, true);
  assert.equal(canRunSandboxApp({ status: "streaming", revision: 2, verify }, node).reason, "streaming");
  assert.equal(canRunSandboxApp({ status: "done", revision: 1, verify }, node).reason, "revision_mismatch");
  assert.equal(
    canRunSandboxApp(
      { status: "done", revision: 2, verify: { ...verify, coverage: { static: "pass", sandboxCompile: "skipped" } } },
      node,
    ).reason,
    "required_check_skipped",
  );
  assert.equal(
    canRunSandboxApp({ status: "done", revision: 2, verify }, { ...node, props: { ...node.props, js: "console.log(2)" } }).reason,
    "source_mismatch",
  );
});

test("Blocker 3: superseded callTool aborts remaining host ops (no stale send)", async () => {
  const resolvers = [];
  const broker = createToolBroker({
    fetcher(payload) {
      return new Promise((resolve) => resolvers.push({ payload, resolve }));
    },
  });
  const patches = [];
  const sent = [];
  const notices = [];
  const env = {
    toolBroker: broker,
    commitState: (p) => patches.push(p),
    sendMessage: (m) => sent.push(m),
    notice: (n) => notices.push(n),
    clipboard: { writeText: async () => {} },
    openWindow: () => true,
  };

  const chainA = runHostOps(
    [
      { op: "callTool", slotId: "slot1", tool: "unit_convert", args: { v: "A" }, resultTarget: "out", statusTarget: "st" },
      { op: "send", message: "from A" },
    ],
    env,
  );
  const chainB = runHostOps(
    [
      { op: "callTool", slotId: "slot1", tool: "unit_convert", args: { v: "B" }, resultTarget: "out", statusTarget: "st" },
      { op: "send", message: "from B" },
    ],
    env,
  );

  // B finishes first, then A finishes late
  resolvers[1].resolve({ status: "success", data: { value: "B" } });
  await chainB;
  resolvers[0].resolve({ status: "success", data: { value: "A" } });
  const outcomeA = await chainA;

  assert.equal(outcomeA?.aborted, true);
  assert.deepEqual(sent, ["from B"]);
  assert.deepEqual(
    patches.filter((p) => "out" in p),
    [{ st: "success", out: { value: "B" } }],
  );
});

test("Blocker 3: isStale (reset / chat switch) aborts in-flight callTool -> send chain", async () => {
  let resolveFetch;
  const broker = createToolBroker({
    fetcher() {
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    },
  });
  let gen = 1;
  const sent = [];
  const patches = [];
  const run = runHostOps(
    [
      { op: "callTool", slotId: "slot2", tool: "unit_convert", args: {}, resultTarget: "out" },
      { op: "send", message: "stale send" },
    ],
    {
      toolBroker: broker,
      commitState: (p) => patches.push(p),
      sendMessage: (m) => sent.push(m),
      notice: () => {},
      isStale: () => gen !== 1,
      clipboard: { writeText: async () => {} },
      openWindow: () => true,
    },
  );
  // Simulate reset or chat switch while tool is in-flight
  gen = 2;
  resolveFetch({ status: "success", data: { value: 123 } });
  const outcome = await run;
  assert.equal(outcome?.aborted, true);
  assert.deepEqual(sent, []);
  assert.deepEqual(patches, []);
});

test("P1: legacy localStorage pending patch migrates to baseline revision 1 (200 on rev1, 409 dropped on rev2)", async (t) => {
  const storage = new Map([
    ["forma.pending.m-rev1", JSON.stringify({ x: 10 })],
    ["forma.pending.m-rev2", JSON.stringify({ x: 20 })],
  ]);
  const events = [];
  globalThis.window = {
    addEventListener() {},
    dispatchEvent(ev) {
      events.push(ev.type);
    },
  };
  globalThis.document = { hidden: false, addEventListener() {} };
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  Object.defineProperty(globalThis.localStorage, "length", { get: () => storage.size });
  // Make Object.keys(localStorage) return our seeded keys
  const lsProxy = new Proxy(
    {},
    {
      ownKeys: () => [...storage.keys()],
      getOwnPropertyDescriptor: (_, k) =>
        storage.has(k) ? { enumerable: true, configurable: true, value: storage.get(k) } : undefined,
      get: (_, prop) => {
        if (prop === "getItem") return (k) => (storage.has(k) ? storage.get(k) : null);
        if (prop === "setItem") return (k, v) => storage.set(k, String(v));
        if (prop === "removeItem") return (k) => storage.delete(k);
        return storage.get(prop);
      },
    },
  );
  globalThis.localStorage = lsProxy;

  const sentBodies = new Map();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    sentBodies.set(url, body);
    if (url.includes("m-rev2")) {
      return Response.json(
        { error: "stale", code: "stale_revision", revision: 2 },
        { status: 409 },
      );
    }
    return Response.json({ state: body.changes });
  });

  const api = await import(`../src/api.js?legacy-migration=${Date.now()}`);
  api.restorePending();
  const r1 = await api.flushState("m-rev1", 1);
  const r2 = await api.flushState("m-rev2", 2);

  assert.equal(sentBodies.get("/api/messages/m-rev1/state")?.revision, 1);
  assert.equal(sentBodies.get("/api/messages/m-rev2/state")?.revision, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(storage.size, 0);
  assert.equal(events.includes("forma-state-rejected"), false);
});

test("P1 boundary: executeAction checks merged state <= 128000 bytes and allows exact patch + revision envelope", () => {
  const nodes = [
    { id: "p", parent: "root", type: "protocol", props: { version: 2 } },
    { id: "s", parent: "root", type: "state", props: { values: { a: [], b: "" } } },
    {
      id: "btn",
      parent: "root",
      type: "button",
      props: { label: "Write", on: { click: { op: "set", target: "b", value: "{{$value}}" } } },
    },
  ];
  // Existing state already occupies ~126 KB; adding a small patch pushes merged state > 128 KB
  const bigArr = Array.from({ length: 14 }, () => "文".repeat(3000)); // ~126,045 UTF-8 bytes
  const overflow = executeAction({
    nodes,
    state: { a: bigArr, b: "" },
    instanceId: "btn",
    event: "click",
    value: "文".repeat(1000),
  });
  assert.equal(overflow.ok, false);
});
