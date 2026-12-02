import assert from "node:assert/strict";
import test from "node:test";
import { executeAction } from "../src/runtime-core.js";
import { runHostOps } from "../src/host-actions.js";
import { createToolBroker } from "../src/tool-broker.js";

const action = {
  op: "callTool", tool: "dataset_query", args: { query: "{{label}}" },
  resultTarget: "result", statusTarget: "status", errorTarget: "error",
};
const detail = { op: "openEntityDetail", refId: "record-{{label}}" };

function execute(click) {
  const nodes = [
    ["protocol", { version: 2 }],
    ["state", { values: { status: "", result: null, error: "", label: "alpha" } }],
    ["computed", { items: [{ name: "derived", expr: "{{label}}" }] }],
    ["button", { label: "Run", on: { click } }],
  ].map(([type, props]) => ({ id: type, type, parent: "root", props }));
  return executeAction({ nodes, instanceId: "button" });
}

function bridge(fetcher) {
  const patches = [], notices = [];
  const handlers = { toolBroker: createToolBroker({ fetcher }),
    commitState: patch => patches.push(patch), notice: text => notices.push(text) };
  return { patches, notices, run(click = action) {
    const result = execute(click);
    assert.equal(result.ok, true, result.error);
    return runHostOps(result.hostOps, handlers);
  }};
}

test("actions resolve arguments, slot and entity references", () => {
  assert.deepEqual(execute([action, detail]).hostOps, [
    { ...action, args: { query: "alpha" }, slotId: "button:dataset_query", confirmed: false },
    { op: "openEntityDetail", refId: "record-alpha" },
  ]);
});

test("invalid targets and non-JSON arguments roll back earlier writes and host operations", () => {
  for (const invalid of [{ resultTarget: "derived" }, { resultTarget: "unknown" },
    { args: { query: "{{$value}}" } }, { args: [] }, { confirmed: "true" }]) {
    const result = execute([detail, { op: "set", target: "label", value: "beta" }, { ...action, ...invalid }]);
    assert.equal(result.ok, false);
    assert.equal(result.patch, null);
    assert.deepEqual(result.hostOps, []);
  }
});

const loading = { status: "loading", error: "" };
test("success commits data atomically and details read the entity registry", async () => {
  const b = bridge(async payload => {
    assert.deepEqual(payload, { tool: "dataset_query", args: { query: "alpha" }, confirmed: false });
    return { status: "success", data: { total: 2 },
      entities: [{ refId: "record-alpha", type: "RecordRef", record: { name: "Ada" } }] };
  });
  await b.run([action, detail, { ...detail, refId: "missing" }]);
  assert.deepEqual(b.patches, [loading, { status: "success", result: { total: 2 }, error: "" }]);
  assert.match(b.notices[0], /Ada/);
  assert.match(b.notices[1], /missing/);
});

test("error and confirmation preserve existing result and notify", async () => {
  for (const [response, patch, notice] of [
    [{ status: "error", error: "permission_denied" }, { status: "error", error: "permission_denied" }, "工具执行失败：permission_denied"],
    [{ status: "confirmation_required", summary: "需要确认" }, { status: "confirmation_required" }, "需要确认"],
  ]) {
    const b = bridge(async () => response);
    await b.run();
    assert.deepEqual(b.patches, [loading, patch]);
    assert.deepEqual(b.notices, [notice]);
  }
});

test("malformed result is rejected before committing any success fields", async () => {
  const b = bridge(async () => ({ status: "success", data: [undefined] }));
  await b.run();
  assert.deepEqual(b.patches.map(p => p.status), ["loading", "error"]);
  assert.ok(!b.patches.some(p => Object.hasOwn(p, "result")));
});

test("superseded completion cannot write the latest result into earlier targets", async () => {
  const pending = [];
  const b = bridge(() => new Promise(resolve => pending.push(resolve)));
  const first = b.run({ ...action, resultTarget: "label" });
  const second = b.run();
  pending[1]({ status: "success", data: 2 });
  await second;
  pending[0]({ status: "error", error: "late" });
  await first;
  assert.deepEqual(b.patches, [loading, loading, { status: "success", result: 2, error: "" }]);
  assert.deepEqual(b.notices, []);
});
