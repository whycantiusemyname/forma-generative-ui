import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProtocolJson,
  codePointLength,
  compileIR,
  executeAction,
} from "../src/runtime-core.js";
import { runHostOps } from "../src/host-actions.js";
import { createToolBroker } from "../src/tool-broker.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function intRange(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const PROTECTED = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "pi",
  "PI",
  "e",
  "$value",
  "$index",
]);

function generateRandomTree(rng) {
  const nodes = [];
  const isV2 = rng() < 0.75;
  if (isV2) {
    nodes.push({ id: "proto", parent: "root", type: "protocol", props: { version: 2 } });
    const stateVals = {};
    const stateCount = intRange(rng, 1, 5);
    const keyPool = [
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
    ];
    for (let i = 0; i < stateCount; i++) {
      stateVals[pick(rng, keyPool)] = intRange(rng, 0, 10);
    }
    nodes.push({ id: "st", parent: "root", type: "state", props: { values: stateVals } });
    if (rng() < 0.7) {
      nodes.push({
        id: "comp",
        parent: "root",
        type: "computed",
        props: {
          items: [
            { name: pick(rng, ["derived_1", "alpha", "pi", "a.b", "sumVal"]), expr: "{{1}}" },
            { name: "derived_2", expr: "{{2}}" },
          ],
        },
      });
    }
  }

  const kinds = [
    "card",
    "input",
    "slider",
    "countdown",
    "list",
    "plot-surface",
    "sandbox-app",
    "button",
  ];
  const bindPool = [
    undefined,
    "alpha",
    "bound_a",
    "bound_b",
    "a.b",
    "pi",
    "__proto__",
    "clock_bind",
    "list_bind",
  ];
  const visualIds = ["root"];
  const count = intRange(rng, 2, 10);
  for (let i = 0; i < count; i++) {
    const kind = pick(rng, kinds);
    const id = rng() < 0.1 ? visualIds[visualIds.length - 1] : `n_${i}`;
    const parent = rng() < 0.1 ? "missing_parent" : pick(rng, visualIds);
    const props = {};
    const bind = pick(rng, bindPool);
    if (bind !== undefined) props.bind = bind;
    if (kind === "list") props.editable = rng() < 0.5;
    if (kind === "plot-surface") {
      if (rng() < 0.5) props.xBind = pick(rng, ["px", "a.b", "pi"]);
      if (rng() < 0.5) props.yBind = pick(rng, ["py", "alpha"]);
    }
    if (kind === "sandbox-app") {
      props.html = "<div>ok</div>";
    }
    nodes.push({ id, parent, type: kind, props });
    if (parent !== "missing_parent" && id !== "root") {
      visualIds.push(id);
    }
  }
  return nodes;
}

test("INV-1 (JS): compileIR enforces disjoint writable/activity/computed key sets across 200 seeded trees", () => {
  for (let seed = 1001; seed <= 1200; seed++) {
    const rng = mulberry32(seed);
    const nodes = generateRandomTree(rng);
    const ir = compileIR(nodes);

    for (const key of ir.writableKeys) {
      assert.match(key, KEY_RE);
      assert.ok(!PROTECTED.has(key));
      assert.ok(!ir.activityKeys.has(key), `seed=${seed} key=${key} in both writable & activity`);
      assert.ok(!ir.computedKeys.has(key), `seed=${seed} key=${key} in both writable & computed`);
      assert.ok(ir.persistableKeys.has(key));
    }
    for (const key of ir.activityKeys.keys()) {
      assert.match(key, KEY_RE);
      assert.ok(!PROTECTED.has(key));
      assert.ok(!ir.computedKeys.has(key), `seed=${seed} key=${key} in both activity & computed`);
      assert.ok(ir.persistableKeys.has(key));
    }
    for (const key of ir.computedKeys) {
      assert.match(key, KEY_RE);
      assert.ok(!PROTECTED.has(key));
      assert.ok(!ir.persistableKeys.has(key));
    }
    const union = new Set([...ir.writableKeys, ...ir.activityKeys.keys()]);
    assert.deepEqual([...ir.persistableKeys].sort(), [...union].sort());
  }
});

function randomValidJson(rng, depth = 0) {
  if (depth >= 4) {
    return pick(rng, [null, true, false, intRange(rng, -500, 500), "中文😀ok"]);
  }
  const kind = intRange(rng, 0, 5);
  if (kind === 0) return null;
  if (kind === 1) return rng() < 0.5;
  if (kind === 2) return Math.round((rng() * 1000 - 500) * 100) / 100;
  if (kind === 3) {
    const unit = pick(rng, ["a", "中", "😀", "{{x}}"]);
    return unit.repeat(intRange(rng, 0, 12));
  }
  if (kind === 4) {
    const len = intRange(rng, 0, 4);
    return Array.from({ length: len }, () => randomValidJson(rng, depth + 1));
  }
  const obj = {};
  const len = intRange(rng, 0, 4);
  for (let i = 0; i < len; i++) {
    obj[`k_${i}_${intRange(rng, 0, 9)}`] = randomValidJson(rng, depth + 1);
  }
  return obj;
}

test("INV-2 (JS): assertProtocolJson enforces Unicode code point, key length, depth, and lossless JSON boundaries", () => {
  const rng = mulberry32(202602);
  for (let i = 0; i < 200; i++) {
    const v = randomValidJson(rng);
    assert.doesNotThrow(() => assertProtocolJson(v));
    assert.deepEqual(JSON.parse(JSON.stringify(v)), v);
  }

  // Exact boundaries
  assert.equal(codePointLength("😀".repeat(4000)), 4000);
  assert.doesNotThrow(() => assertProtocolJson("😀".repeat(4000)));
  assert.throws(() => assertProtocolJson("😀".repeat(4001)));

  assert.doesNotThrow(() => assertProtocolJson({ ["😀".repeat(128)]: 1 }));
  assert.throws(() => assertProtocolJson({ ["😀".repeat(129)]: 1 }));

  // Depth 6 accepted, depth 7 rejected
  const depth6 = [[[[[[1]]]]]];
  const depth7 = [[[[[[[1]]]]]]];
  assert.doesNotThrow(() => assertProtocolJson(depth6));
  assert.throws(() => assertProtocolJson(depth7));

  // Array length 200 accepted, 201 rejected
  assert.doesNotThrow(() => assertProtocolJson(Array.from({ length: 200 }, (_, i) => i)));
  assert.throws(() => assertProtocolJson(Array.from({ length: 201 }, (_, i) => i)));

  // Object key count 64 accepted, 65 rejected
  const obj64 = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`k${i}`, i]));
  const obj65 = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i]));
  assert.doesNotThrow(() => assertProtocolJson(obj64));
  assert.throws(() => assertProtocolJson(obj65));

  // Non-JSON / unsafe values rejected
  for (const bad of [
    undefined,
    NaN,
    Infinity,
    -Infinity,
    { constructor: 1 },
    { prototype: 1 },
    JSON.parse('{"__proto__":1}'),
    [1, undefined, 2],
  ]) {
    assert.throws(() => assertProtocolJson(bad));
  }
});

test("INV-4: 600 seeded randomized action sequences guarantee atomicity on failure and JSON losslessness on success", () => {
  const baseNodes = [
    { id: "p", parent: "root", type: "protocol", props: { version: 2 } },
    {
      id: "s",
      parent: "root",
      type: "state",
      props: {
        values: {
          count: 5,
          flag: false,
          label: "初始",
          items: [
            { id: "i1", name: "甲", score: 10 },
            { id: "i2", name: "乙", score: 20 },
            { id: "i3", name: "丙", score: 30 },
          ],
        },
      },
    },
    {
      id: "c",
      parent: "root",
      type: "computed",
      props: {
        items: [
          { name: "totalScore", expr: "{{sum(items, r => r.score)}}" },
          { name: "itemCount", expr: "{{len(items)}}" },
        ],
      },
    },
  ];
  const baseIr = compileIR(baseNodes);

  let okCount = 0;
  let failCount = 0;

  for (let seed = 20260001; seed <= 20260600; seed++) {
    const rng = mulberry32(seed);
    const initialState = {
      count: intRange(rng, 0, 50),
      flag: rng() < 0.5,
      label: pick(rng, ["你好", "测试 {{count}}", "😀🚀", ""]),
      items: [
        { id: "i1", name: "甲", score: intRange(rng, 1, 50) },
        { id: "i2", name: "乙", score: intRange(rng, 1, 50) },
        { id: "i3", name: "丙", score: intRange(rng, 1, 50) },
      ],
    };

    const makeValidOp = () => {
      const choice = intRange(rng, 0, 8);
      if (choice === 0) return { op: "set", target: "count", value: "{{count + 1}}" };
      if (choice === 1) return { op: "toggle", target: "flag" };
      if (choice === 2) return { op: "set", target: "label", value: pick(rng, ["新标签", "{{label}}!", "中文😀"]) };
      if (choice === 3) {
        return {
          op: "push",
          target: "items",
          item: { id: "{{uid('row')}}", name: "新增", score: intRange(rng, 1, 99) },
        };
      }
      if (choice === 4) {
        return {
          op: "update",
          target: "items",
          byId: "i1",
          patch: { score: intRange(rng, 1, 100) },
        };
      }
      if (choice === 5) {
        return {
          op: "update",
          target: "items",
          where: "r => r.score > 15",
          patch: { name: "高分" },
        };
      }
      if (choice === 6) {
        return {
          op: "remove",
          target: "items",
          where: "r => r.score < 5",
        };
      }
      if (choice === 7) return { op: "toast", text: "步数 {{count}} 总分 {{totalScore}}" };
      return {
        op: "if",
        test: "{{flag}}",
        then: [{ op: "set", target: "count", value: "{{count + 2}}" }],
        else: [{ op: "toggle", target: "flag" }],
      };
    };

    const makeFailingOp = () =>
      pick(rng, [
        { op: "set", target: "totalScore", value: 99 },
        { op: "set", target: "undeclaredKey", value: 1 },
        { op: "set", target: "count", value: "{{unknownVar}}" },
        { op: "set", target: "count", value: "{{1 / 0}}" },
        { op: "remove", target: "items", byId: "does_not_exist" },
        { op: "openUrl", url: "javascript:alert(1)" },
        { op: "set", target: "label", value: "😀".repeat(4001) },
        { op: "set", target: "items", value: [[[[[[[1]]]]]]] },
        { op: "update", target: "count", byId: "i1", patch: { x: 1 } },
      ]);

    const seqLen = intRange(rng, 1, 5);
    const actions = [];
    for (let j = 0; j < seqLen; j++) {
      actions.push(makeValidOp());
    }
    // Inject a failing operation in ~50% of sequences after valid prefix writes & host ops
    const shouldFail = rng() < 0.5;
    if (shouldFail) {
      actions.push({ op: "copy", text: "prefix-copy" });
      actions.push(makeFailingOp());
    }

    const btn = {
      id: "btn_rand",
      parent: "root",
      type: "button",
      props: { label: "Run", on: { click: actions } },
    };
    const before = structuredClone(initialState);
    const res = executeAction({
      nodes: [...baseNodes, btn],
      state: initialState,
      instanceId: "btn_rand",
      event: "click",
    });

    if (!res.ok) {
      failCount++;
      assert.equal(res.patch, null, `seed=${seed}: failed action must emit null patch`);
      assert.deepEqual(res.hostOps, [], `seed=${seed}: failed action must emit zero hostOps`);
      assert.deepEqual(res.nextState, before, `seed=${seed}: failed action must not mutate state`);
    } else {
      okCount++;
      assert.equal(shouldFail, false, `seed=${seed}: injected failing op unexpectedly succeeded`);
      assert.doesNotThrow(() => assertProtocolJson(res.patch));
      assert.deepEqual(
        JSON.parse(JSON.stringify(res.patch)),
        res.patch,
        `seed=${seed}: patch must round-trip losslessly through JSON`,
      );
      for (const key of Object.keys(res.patch)) {
        assert.ok(baseIr.writableKeys.has(key));
        assert.ok(!baseIr.computedKeys.has(key));
      }
      assert.deepEqual({ ...before, ...res.patch }, res.nextState);
    }
  }

  assert.ok(okCount >= 200, `expected >=200 passing sequences, got ${okCount}`);
  assert.ok(failCount >= 200, `expected >=200 failing sequences, got ${failCount}`);
});

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      result.push([items[i], ...perm]);
    }
  }
  return result;
}

test("INV-6: exhaustive 2-way & 3-way completion-order permutations of callTool -> send + reset/stale abort", async () => {
  for (const n of [2, 3]) {
    const indices = Array.from({ length: n }, (_, i) => i);
    const allOrders = permutations(indices);
    assert.equal(allOrders.length, n === 2 ? 2 : 6);

    for (const order of allOrders) {
      const pending = [];
      const broker = createToolBroker({
        fetcher(payload) {
          return new Promise((resolve) => {
            pending.push({ payload, resolve });
          });
        },
      });
      const patches = [];
      const sent = [];
      const copied = [];
      const notices = [];
      const env = {
        toolBroker: broker,
        commitState: (p) => patches.push(p),
        sendMessage: (m) => sent.push(m),
        notice: (msg) => notices.push(msg),
        clipboard: {
          writeText: async (text) => {
            copied.push(text);
          },
        },
        openWindow: () => true,
      };

      const chains = indices.map((i) =>
        runHostOps(
          [
            {
              op: "callTool",
              slotId: "shared_slot",
              tool: "unit_convert",
              args: { seq: i },
              resultTarget: "out",
              statusTarget: "st",
            },
            { op: "toast", text: `toast-${i}` },
            { op: "copy", text: `copy-${i}`, notice: `copied-${i}` },
            { op: "send", message: `send-${i}` },
          ],
          env,
        ),
      );

      for (const idx of order) {
        pending[idx].resolve({ status: "success", data: { winner: idx } });
        await Promise.resolve();
      }
      const outcomes = await Promise.all(chains);

      const winner = n - 1;
      assert.deepEqual(
        sent,
        [`send-${winner}`],
        `n=${n} order=${order}: only latest caller may send`,
      );
      assert.deepEqual(
        copied,
        [`copy-${winner}`],
        `n=${n} order=${order}: only latest caller may copy`,
      );
      for (let i = 0; i < winner; i++) {
        assert.equal(
          outcomes[i]?.aborted,
          true,
          `n=${n} order=${order}: caller ${i} must abort`,
        );
        assert.ok(!notices.includes(`toast-${i}`));
      }
      const committedOut = patches.filter((p) => "out" in p);
      assert.deepEqual(committedOut, [{ st: "success", out: { winner } }]);
    }
  }

  // Reset / stale abort before launch, mid-flight, and on widget reset (actionGen + broker.reset)
  for (const mode of ["stale_before", "stale_midflight", "widget_reset", "stale_before_send"]) {
    let resolveFetch;
    const broker = createToolBroker({
      fetcher() {
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      },
    });
    let stale = mode === "stale_before";
    const sent = [];
    const patches = [];
    const copied = [];
    const opened = [];

    const runPromise = runHostOps(
      [
        {
          op: "callTool",
          slotId: "slot_reset",
          tool: "unit_convert",
          args: {},
          resultTarget: "out",
        },
        { op: "copy", text: "never" },
        { op: "openUrl", url: "https://example.com" },
        { op: "send", message: "never" },
      ],
      {
        toolBroker: broker,
        commitState: (p) => {
          patches.push(p);
          if (mode === "stale_before_send" && "out" in p) {
            stale = true;
          }
        },
        sendMessage: (m) => sent.push(m),
        notice: () => {},
        isStale: () => stale,
        clipboard: { writeText: async (t) => copied.push(t) },
        openWindow: (u) => {
          opened.push(u);
          return true;
        },
      },
    );

    if (mode === "stale_midflight") {
      stale = true;
      resolveFetch({ status: "success", data: { value: 99 } });
    } else if (mode === "widget_reset") {
      // Mirrors widgets.jsx reset(): bumps actionGen (isStale) and resets the slot
      stale = true;
      broker.reset("slot_reset");
      resolveFetch({ status: "success", data: { value: 99 } });
    } else if (mode === "stale_before_send") {
      resolveFetch({ status: "success", data: { value: 99 } });
    }

    const outcome = await runPromise;
    assert.equal(outcome?.aborted, true, `mode=${mode} must abort`);
    assert.deepEqual(sent, [], `mode=${mode}: must not send`);
    assert.deepEqual(copied, [], `mode=${mode}: must not copy`);
    assert.deepEqual(opened, [], `mode=${mode}: must not openUrl`);
    if (mode !== "stale_before_send") {
      assert.deepEqual(patches, [], `mode=${mode}: must not commit state`);
    }
  }
});
