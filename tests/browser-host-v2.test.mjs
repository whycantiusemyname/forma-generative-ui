import assert from "node:assert/strict";
import test from "node:test";
import { runHostOps } from "../src/host-actions.js";

test("copy reports clipboard success and failure", async () => {
  const notices = [], copied = [];
  const deps = { notice: (text) => notices.push(text), clipboard: {
    writeText: async (text) => copied.push(text),
  }};
  await runHostOps([{ op: "copy", text: "甲" }, { op: "copy", text: "乙", notice: "完成" }], deps);
  assert.deepEqual(copied, ["甲", "乙"]);
  assert.deepEqual(notices, ["已复制", "完成"]);
  deps.clipboard.writeText = async () => { throw Error("denied"); };
  await runHostOps([{ op: "copy", text: "丙" }], deps);
  assert.match(notices.at(-1), /复制失败/);
});

test("openUrl validates absolute HTTP(S) and reports blocked windows", async () => {
  const notices = [], opened = [];
  const deps = { notice: (text) => notices.push(text), openWindow: (...args) => {
    opened.push(args);
    return null;
  }};
  for (const url of ["javascript:alert(1)", "data:text/plain,foo", "https://", "/relative", "https://[broken"])
    await runHostOps([{ op: "openUrl", url }], deps);
  assert.equal(opened.length, 0);
  assert.equal(notices.length, 5);
  await runHostOps([{ op: "openUrl", url: "https://example.org/" }], deps);
  assert.deepEqual(opened, [["https://example.org/", "_blank", "noopener,noreferrer"]]);
  assert.match(notices.at(-1), /弹窗/);
});

test("toast forwards text and send terminates the sequence", async () => {
  const notices = [], sent = [];
  await runHostOps([
    { op: "toast", text: "开始" }, { op: "send", message: "第一条" }, { op: "send", message: "第二条" },
  ], { notice: (text) => notices.push(text), sendMessage: (text) => sent.push(text) });
  assert.deepEqual(notices, ["开始"]);
  assert.deepEqual(sent, ["第一条"]);
});

async function browser(t) {
  const storage = new Map();
  const win = new EventTarget();
  for (const [key, value] of Object.entries({
    window: win, document: new EventTarget(),
    localStorage: {
      setItem: (k, v) => storage.set(k, v),
      getItem: (k) => storage.get(k),
      removeItem: (k) => storage.delete(k),
    },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  return { api: await import(`../src/api.js?test=${encodeURIComponent(t.name)}`), win, storage };
}

test("HTTP 400 clears the offline patch and blocks submission until corrected", async (t) => {
  const { api, win, storage } = await browser(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "校验失败" }, { status: 400 }));
  const events = [];
  win.addEventListener("forma-state-rejected", (e) => events.push(e.detail));
  api.queueState("m", { count: "bad" });
  const failure = { ok: false, error: "校验失败", status: 400 };
  assert.deepEqual(await api.flushState("m"), failure);
  assert.equal(storage.size, 0);
  assert.deepEqual(api.outstanding("m"), {});
  assert.deepEqual(events, [{ id: "m", error: "校验失败" }]);
  assert.deepEqual(await api.flushState("m"), failure);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => Response.json({}));
  api.queueState("m", { count: 2 });
  assert.deepEqual(await api.flushState("m"), { ok: true });
});

test("network failure retains offline state and retries automatically", async (t) => {
  const { api, win, storage } = await browser(t);
  const notices = [];
  win.addEventListener("forma-save-error", () => notices.push(true));
  const requestBodies = [];
  let restored;
  const retried = new Promise((resolve) => { restored = resolve; });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    requestBodies.push(JSON.parse(init.body));
    if (requestBodies.length === 1) throw Error("offline");
    restored();
    return Response.json({});
  });
  api.queueState("m", { count: 4 });
  assert.equal((await api.flushState("m")).ok, false);
  assert.deepEqual(notices, [true]);
  assert.equal(storage.get("forma.pending.m"), '{"count":4}');
  await retried;
  assert.deepEqual(await api.flushState("m"), { ok: true });
  assert.equal(storage.size, 0);
  assert.deepEqual(requestBodies, [{ changes: { count: 4 } }, { changes: { count: 4 } }]);
});

test("flush waits for edits queued during an in-flight save", async (t) => {
  const { api } = await browser(t);
  const requests = [];
  t.mock.method(globalThis, "fetch", () => new Promise((resolve) => requests.push(resolve)));
  api.queueState("m", { count: 1 });
  const flush = api.flushState("m");
  api.queueState("m", { count: 2 });
  requests[0](Response.json({}));
  let finished = false;
  flush.then(() => { finished = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  requests[1](Response.json({}));
  assert.deepEqual(await flush, { ok: true });
});

test("non-JSON HTTP 503 keeps the patch for a later flush", async (t) => {
  const { api, storage } = await browser(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("Unavailable", { status: 503 }));
  api.queueState("m", { value: 1 });
  const result = await api.flushState("m");
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(storage.size, 1);
  fetch.mock.mockImplementation(async () => Response.json({}));
  assert.deepEqual(await api.flushState("m"), { ok: true });
  assert.equal(storage.size, 0);
});
