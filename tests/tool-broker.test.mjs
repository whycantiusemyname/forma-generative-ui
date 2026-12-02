import test from "node:test";
import assert from "node:assert/strict";
import { createToolBroker } from "../src/tool-broker.js";

const request = { tool: "dataset_query", args: {} };
const entity = { type: "RecordRef", refId: "entity_a", record: { x: 1 } };
const success = { status: "success", entities: [entity] };

test("slots go idle, loading, success and share entity ownership", async () => {
  const events = [];
  const b = createToolBroker({ fetcher: async () => success, onChange: (_, s) => events.push(s.status) });
  assert.equal(b.getState("a").status, "idle");
  const done = b.invoke("a", request);
  assert.equal(b.getState("a").status, "loading");
  await done;
  assert.deepEqual(events, ["loading", "success"]);
  await b.invoke("b", request);
  b.reset("a");
  assert.deepEqual(b.getEntity(entity.refId), entity);
  assert.deepEqual(b.listEntities(), [entity]);
  b.reset("b");
  assert.equal(b.getEntity(entity.refId), undefined);
});

test("retry uses initial arguments and requires fresh permission", async () => {
  const calls = [];
  const b = createToolBroker({ fetcher: async req => {
    calls.push(req);
    if (calls.length === 1) throw Error();
    return success;
  } });
  const args = { value: 3 };
  await b.invoke("a", { tool: "convert", args, confirmed: true });
  args.value = 4;
  assert.equal(b.getState("a").status, "error");
  assert.equal((await b.retry("a")).status, "success");
  assert.deepEqual(calls[1], { tool: "convert", args: { value: 3 }, confirmed: false });
});

test("explicit confirmation completes pending request", async () => {
  const b = createToolBroker({ fetcher: async req => req.confirmed ? success :
    { status: "confirmation_required", confirmationToken: "token" } });
  const pending = await b.invoke("a", request);
  assert.equal(pending.status, "confirmation_required");
  assert.equal(pending.confirmationToken, "token");
  assert.equal((await b.invoke("a", { ...request, confirmed: true })).status, "success");
});

test("late responses cannot publish after replacement or reset", async () => {
  const calls = [];
  const b = createToolBroker({ fetcher: (_, { signal }) => new Promise(resolve => calls.push({ signal, resolve })) });
  const old = b.invoke("a", request);
  const next = b.invoke("a", request);
  assert.ok(calls[0].signal.aborted);
  calls[1].resolve(success);
  await next;
  calls[0].resolve({ status: "error" });
  await old;
  assert.equal(b.getState("a").status, "success");
  const late = b.invoke("a", request);
  b.reset("a");
  calls[2].resolve(success);
  await late;
  assert.equal(b.getState("a").status, "idle");
  assert.deepEqual(b.listEntities(), []);
});
