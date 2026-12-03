import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "esbuild";
import { canRunSandboxApp, sandboxSourceHash } from "../src/sandbox-contract.js";

const { outputFiles } = await build({
  entryPoints: ["src/sandbox-app.jsx"],
  bundle: true,
  format: "cjs",
  platform: "node",
  write: false,
  external: ["react", "react-dom", "lucide-react"],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "stub-css",
      setup(b) {
        b.onResolve({ filter: /\.css$/ }, (args) => ({
          path: args.path,
          namespace: "stub-css",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub-css" }, () => ({
          contents: "",
          loader: "js",
        }));
      },
    },
  ],
});

const sandboxModule = { exports: {} };
new Function("require", "module", "exports", outputFiles[0].text)(
  createRequire(import.meta.url),
  sandboxModule,
  sandboxModule.exports,
);

const {
  SandboxApp,
  SANDBOX_MIN_HEIGHT,
  SANDBOX_MAX_HEIGHT,
  SANDBOX_SAVE_THROTTLE_MS,
  filterAuthorizedCapabilities,
  clampSandboxHeight,
  handleSandboxMessage,
  sandboxMountKey,
  createStateThrottler,
} = sandboxModule.exports;

function renderSandbox(props) {
  return renderToStaticMarkup(React.createElement(SandboxApp, props));
}

function makeNode(overrides = {}) {
  return {
    id: "sim",
    parent: "root",
    type: "sandbox-app",
    props: {
      title: "单摆实验",
      summary: "拖动角度观察单摆周期变化",
      bind: "simState",
      height: 420,
      capabilities: ["state", "resize"],
      html: "<div id='app'>摆角</div>",
      css: "#app { padding: 12px; }",
      js: "const s = FormaSandbox.getState();",
      initialState: { angle: 30 },
      ...(overrides.props || {}),
    },
    ...overrides,
    props: {
      title: "单摆实验",
      summary: "拖动角度观察单摆周期变化",
      bind: "simState",
      height: 420,
      capabilities: ["state", "resize"],
      html: "<div id='app'>摆角</div>",
      css: "#app { padding: 12px; }",
      js: "const s = FormaSandbox.getState();",
      initialState: { angle: 30 },
      ...(overrides.props || {}),
    },
  };
}

function makeVerifiedMessage(node, overrides = {}) {
  const hash = sandboxSourceHash(node);
  const revision = overrides.revision ?? 1;
  return {
    id: "m1",
    status: "done",
    revision,
    verify: {
      ok: true,
      revision,
      blocking: [],
      coverage: {
        static: "pass",
        sandboxCompile: "pass",
        defaultEval: "skipped",
      },
      hasDslDynamic: false,
      sourceHashes: { [node.id]: hash },
    },
    ...overrides,
  };
}

test("canRunSandboxApp & <SandboxApp> gate all 6 rejection modes and never mount iframe when blocked", () => {
  const node = makeNode();
  const baseMsg = makeVerifiedMessage(node);

  const rejectedCases = [
    {
      name: "streaming",
      message: { ...baseMsg, status: "streaming" },
      expectedReason: "streaming",
    },
    {
      name: "missing_report",
      message: { id: "m1", status: "done", revision: 1 },
      expectedReason: "missing_report",
    },
    {
      name: "revision_mismatch",
      message: { ...baseMsg, revision: 3 },
      expectedReason: "revision_mismatch",
    },
    {
      name: "source_mismatch",
      message: baseMsg,
      node: makeNode({ props: { js: "const tampered = true;" } }),
      expectedReason: "source_mismatch",
    },
    {
      name: "blocking_errors",
      message: {
        ...baseMsg,
        verify: {
          ...baseMsg.verify,
          ok: false,
          blocking: [
            { code: "E_SANDBOX_SYNTAX", nodeId: "sim", message: "Unexpected token" },
          ],
        },
      },
      expectedReason: "blocking_errors",
      expectDiagnosticText: "Unexpected token",
    },
    {
      name: "required_check_skipped (sandboxCompile)",
      message: {
        ...baseMsg,
        verify: {
          ...baseMsg.verify,
          coverage: { static: "pass", sandboxCompile: "skipped" },
        },
      },
      expectedReason: "required_check_skipped",
    },
    {
      name: "required_check_skipped (mixed hasDslDynamic + defaultEval skipped)",
      message: {
        ...baseMsg,
        verify: {
          ...baseMsg.verify,
          hasDslDynamic: true,
          coverage: {
            static: "pass",
            sandboxCompile: "pass",
            defaultEval: "skipped",
          },
        },
      },
      expectedReason: "required_check_skipped",
    },
  ];

  for (const tc of rejectedCases) {
    const targetNode = tc.node || node;
    const gate = canRunSandboxApp(tc.message, targetNode);
    assert.equal(gate.allowed, false, tc.name);
    assert.equal(gate.reason, tc.expectedReason, tc.name);

    // Passing a manual verified=true shortcut must NEVER bypass the gate
    const markup = renderSandbox({
      node: targetNode,
      message: tc.message,
      verified: true,
    });
    assert.ok(!markup.includes("<iframe"), `${tc.name} must NOT render iframe`);
    assert.ok(
      markup.includes(`data-sandbox-reason="${tc.expectedReason}"`),
      `${tc.name} should expose gate reason`,
    );
    assert.ok(markup.includes("单摆实验"), `${tc.name} should render title`);
    assert.ok(markup.includes("源码"), `${tc.name} should offer read-only Source tab`);
    if (tc.expectDiagnosticText) {
      assert.ok(
        markup.includes(tc.expectDiagnosticText),
        `${tc.name} should render blocking diagnostic`,
      );
    }
  }
});

test("canRunSandboxApp & <SandboxApp> allow verified done and example messages with strict iframe sandbox", () => {
  assert.equal(typeof SandboxApp, "function");
  const node = makeNode();
  for (const status of ["done", "example"]) {
    const message = makeVerifiedMessage(node, { status });
    const gate = canRunSandboxApp(message, node);
    assert.equal(gate.allowed, true, status);

    const markup = renderSandbox({ node, message });
    assert.ok(markup.includes("<iframe"), `${status} should mount iframe`);
    assert.ok(
      markup.includes('src="/sandbox/runner.html"'),
      `${status} should point iframe to /sandbox/runner.html`,
    );
    assert.ok(
      markup.includes('sandbox="allow-scripts"'),
      `${status} must use sandbox="allow-scripts" only`,
    );
    assert.match(
      markup,
      /referrerpolicy="no-referrer"/i,
      `${status} must set referrerpolicy="no-referrer"`,
    );
    for (const forbidden of [
      "allow-same-origin",
      "allow-top-navigation",
      "allow-popups",
      "allow-forms",
    ]) {
      assert.ok(!markup.includes(forbidden), `iframe must NOT include ${forbidden}`);
    }
    assert.ok(markup.includes("暂停/卸载"));
    assert.ok(markup.includes("重载"));
    assert.ok(markup.includes("重置状态"));
  }
});

test("src/sandbox-app.jsx never grants allow-same-origin or unsafe sandbox flags", () => {
  const src = readFileSync(
    new URL("../src/sandbox-app.jsx", import.meta.url),
    "utf8",
  );
  for (const forbidden of [
    "allow-same-origin",
    "allow-top-navigation",
    "allow-popups",
    "allow-forms",
    "dangerouslySetInnerHTML",
  ]) {
    assert.ok(
      !src.includes(forbidden),
      `src/sandbox-app.jsx must not contain ${forbidden}`,
    );
  }
});

test("filterAuthorizedCapabilities only allows state and resize and rejects self-granted send/callTool", () => {
  assert.deepEqual(
    filterAuthorizedCapabilities(["state", "resize", "send", "callTool", "state"]),
    {
      authorized: ["state", "resize"],
      denied: ["send", "callTool"],
    },
  );
  assert.deepEqual(filterAuthorizedCapabilities(["send", "callTool"]), {
    authorized: [],
    denied: ["send", "callTool"],
  });
  assert.deepEqual(filterAuthorizedCapabilities([]), {
    authorized: [],
    denied: [],
  });
  assert.deepEqual(filterAuthorizedCapabilities(undefined), {
    authorized: [],
    denied: [],
  });

  // Card displays warning notice when unauthorized capabilities are requested
  const node = makeNode({
    props: { capabilities: ["state", "resize", "send", "callTool"] },
  });
  const message = makeVerifiedMessage(node);
  const markup = renderSandbox({ node, message });
  assert.ok(markup.includes("已忽略未授权能力"));
  assert.ok(markup.includes("send"));
  assert.ok(markup.includes("callTool"));
});

test("clampSandboxHeight clamps to [160, 1200] and handles non-finite inputs", () => {
  assert.equal(SANDBOX_MIN_HEIGHT, 160);
  assert.equal(SANDBOX_MAX_HEIGHT, 1200);
  assert.equal(clampSandboxHeight(0), 160);
  assert.equal(clampSandboxHeight(-100), 160);
  assert.equal(clampSandboxHeight(159), 160);
  assert.equal(clampSandboxHeight(160), 160);
  assert.equal(clampSandboxHeight(420.6), 421);
  assert.equal(clampSandboxHeight(1200), 1200);
  assert.equal(clampSandboxHeight(5000), 1200);
  assert.equal(clampSandboxHeight(Number.NaN, 300), 300);
  assert.equal(clampSandboxHeight(Number.POSITIVE_INFINITY, 2000), 1200);
  assert.equal(clampSandboxHeight("800", 280), 280);
  assert.equal(clampSandboxHeight(null, 50), 160);
});

test("handleSandboxMessage enforces event.source, per-mount token, capability membership, and protocol JSON", () => {
  const win = { id: "iframe-win" };
  const foreignWin = { id: "other-win" };
  const token = "tok-12345";
  const events = [];

  const baseCtx = {
    contentWindow: win,
    activeToken: token,
    authorizedCaps: ["state", "resize", "send", "callTool"],
    bind: "simState",
    initialized: false,
    onReady: () => events.push(["ready"]),
    onSaveState: (s) => events.push(["saveState", s]),
    onResize: (h) => events.push(["resize", h]),
    onError: (e) => events.push(["error", e]),
  };

  // Foreign source rejected even for ready
  assert.deepEqual(
    handleSandboxMessage(
      { source: foreignWin, data: { type: "forma-sandbox:ready" } },
      baseCtx,
    ),
    { handled: false, reason: "source_mismatch" },
  );

  // Ready accepted once
  assert.deepEqual(
    handleSandboxMessage(
      { source: win, data: { type: "forma-sandbox:ready" } },
      baseCtx,
    ),
    { handled: true, action: "init" },
  );
  assert.deepEqual(
    handleSandboxMessage(
      { source: win, data: { type: "forma-sandbox:ready" } },
      { ...baseCtx, initialized: true },
    ),
    { handled: false, reason: "already_initialized" },
  );

  // Token mismatch rejected on saveState, resize, error
  for (const msg of [
    { type: "forma-sandbox:saveState", token: "wrong", state: { a: 1 } },
    { type: "forma-sandbox:resize", token: "", height: 300 },
    { type: "forma-sandbox:error", message: "boom" },
  ]) {
    assert.deepEqual(
      handleSandboxMessage({ source: win, data: msg }, { ...baseCtx, initialized: true }),
      { handled: false, reason: "token_mismatch" },
    );
  }

  // Foreign source rejected even with valid token
  assert.deepEqual(
    handleSandboxMessage(
      {
        source: foreignWin,
        data: { type: "forma-sandbox:saveState", token, state: { a: 1 } },
      },
      { ...baseCtx, initialized: true },
    ),
    { handled: false, reason: "source_mismatch" },
  );

  // Capability denial when state or resize not authorized
  assert.deepEqual(
    handleSandboxMessage(
      {
        source: win,
        data: { type: "forma-sandbox:saveState", token, state: { a: 1 } },
      },
      { ...baseCtx, authorizedCaps: ["resize"], initialized: true },
    ),
    { handled: false, reason: "capability_denied" },
  );
  assert.deepEqual(
    handleSandboxMessage(
      {
        source: win,
        data: { type: "forma-sandbox:resize", token, height: 400 },
      },
      { ...baseCtx, authorizedCaps: ["state"], initialized: true },
    ),
    { handled: false, reason: "capability_denied" },
  );

  // Unsupported/self-granted message types (send/callTool) rejected even with valid token
  assert.deepEqual(
    handleSandboxMessage(
      { source: win, data: { type: "forma-sandbox:send", token, text: "hi" } },
      { ...baseCtx, initialized: true },
    ),
    { handled: false, reason: "unsupported_type" },
  );
  assert.deepEqual(
    handleSandboxMessage(
      { source: win, data: { type: "forma-sandbox:callTool", token, tool: "x" } },
      { ...baseCtx, initialized: true },
    ),
    { handled: false, reason: "unsupported_type" },
  );

  // Protocol JSON validation rejects non-finite numbers and oversized nested keys
  const badJsonRes = handleSandboxMessage(
    {
      source: win,
      data: { type: "forma-sandbox:saveState", token, state: { x: Number.NaN } },
    },
    { ...baseCtx, initialized: true },
  );
  assert.equal(badJsonRes.handled, false);
  assert.equal(badJsonRes.reason, "invalid_state");

  const badKeyRes = handleSandboxMessage(
    {
      source: win,
      data: {
        type: "forma-sandbox:saveState",
        token,
        state: { ["k".repeat(129)]: 1 },
      },
    },
    { ...baseCtx, initialized: true },
  );
  assert.equal(badKeyRes.handled, false);
  assert.equal(badKeyRes.reason, "invalid_state");

  // Valid saveState, resize (clamped), and error succeed
  assert.deepEqual(
    handleSandboxMessage(
      {
        source: win,
        data: { type: "forma-sandbox:saveState", token, state: { angle: 45 } },
      },
      { ...baseCtx, initialized: true },
    ),
    { handled: true, action: "saveState", state: { angle: 45 } },
  );
  assert.deepEqual(
    handleSandboxMessage(
      {
        source: win,
        data: { type: "forma-sandbox:resize", token, height: 2400 },
      },
      { ...baseCtx, initialized: true },
    ),
    { handled: true, action: "resize", height: 1200 },
  );
  assert.deepEqual(
    handleSandboxMessage(
      {
        source: win,
        data: {
          type: "forma-sandbox:error",
          token,
          message: "TypeError: x is undefined",
          stack: "at runner:1:1",
        },
      },
      { ...baseCtx, initialized: true },
    ),
    {
      handled: true,
      action: "error",
      error: { message: "TypeError: x is undefined", stack: "at runner:1:1" },
    },
  );

  assert.deepEqual(events, [
    ["ready"],
    ["saveState", { angle: 45 }],
    ["resize", 1200],
    ["error", { message: "TypeError: x is undefined", stack: "at runner:1:1" }],
  ]);
});

test("createStateThrottler enforces >= 150ms commit interval and cancels cleanly on unmount/reset", () => {
  assert.ok(SANDBOX_SAVE_THROTTLE_MS >= 150);
  let clock = 1000;
  let nextTimerId = 1;
  const timers = new Map();
  const committed = [];

  const throttler = createStateThrottler((val) => committed.push([clock, val]), {
    intervalMs: 150,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: clock + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });

  // First push commits immediately
  assert.equal(throttler.push({ step: 1 }), "immediate");
  assert.deepEqual(committed, [[1000, { step: 1 }]]);

  // Rapid pushes within 150ms are queued and coalesced
  clock = 1040;
  assert.equal(throttler.push({ step: 2 }), "queued");
  clock = 1090;
  assert.equal(throttler.push({ step: 3 }), "queued");
  assert.equal(committed.length, 1);
  assert.equal(timers.size, 1);

  // Fire timer at >= 150ms
  const [[id, entry]] = [...timers.entries()];
  assert.ok(entry.runAt >= 1150);
  clock = entry.runAt;
  timers.delete(id);
  entry.fn();
  assert.deepEqual(committed, [
    [1000, { step: 1 }],
    [1150, { step: 3 }],
  ]);

  // Cancel discards pending write so unmount/reset/pause cannot commit stale state
  clock = 1200;
  throttler.push({ step: 4 });
  assert.equal(timers.size, 1);
  throttler.cancel();
  assert.equal(timers.size, 0);
  assert.equal(committed.length, 2);
});

test("mount fingerprint remains stable across saveState/resize and only changes on source or reloadNonce change", () => {
  const nodeA = makeNode();
  const keyA = sandboxMountKey(nodeA, 0);

  // Re-created node object with updated title/summary/height (e.g. after saveState/resize re-render)
  const nodeAfterStateAndResize = makeNode({
    props: { title: "单摆实验（已更新）", summary: "新说明", height: 640 },
  });
  assert.equal(sandboxMountKey(nodeAfterStateAndResize, 0), keyA);

  // Explicit reloadNonce increments remount key
  assert.notEqual(sandboxMountKey(nodeA, 1), keyA);

  // Source modification changes remount key
  const nodeModifiedJs = makeNode({ props: { js: "console.log('v2');" } });
  assert.notEqual(sandboxMountKey(nodeModifiedJs, 0), keyA);
  const nodeModifiedHtml = makeNode({ props: { html: "<div>v2</div>" } });
  assert.notEqual(sandboxMountKey(nodeModifiedHtml, 0), keyA);
});

test("public/sandbox-runner.html handshake, capability filtering, non-recompiling reset/state, and error reporting", () => {
  const runnerHtml = readFileSync(
    new URL("../public/sandbox-runner.html", import.meta.url),
    "utf8",
  );
  const scriptMatch = runnerHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, "sandbox-runner.html must include inline runner script");

  const posted = [];
  const listeners = new Map();
  const appendedScripts = [];
  const rootEl = {
    innerHTML: "",
    scrollHeight: 320,
    getBoundingClientRect: () => ({ height: 320 }),
  };
  const styleEl = { textContent: "" };
  const parentWin = {
    postMessage(msg, targetOrigin) {
      posted.push({
        msg: JSON.parse(JSON.stringify(msg)),
        targetOrigin,
      });
    },
  };

  const sandboxCtx = {
    Object,
    Array,
    JSON,
    Math,
    String,
    Number,
    Error,
    isFinite,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    document: {
      documentElement: { dataset: {}, style: {} },
      getElementById(id) {
        if (id === "root") return rootEl;
        if (id === "forma-sandbox-style") return styleEl;
        return null;
      },
      createElement(tag) {
        return { tagName: tag.toUpperCase(), textContent: "" };
      },
      body: {
        appendChild(el) {
          appendedScripts.push(el.textContent);
          runInNewContext(el.textContent, sandboxCtx);
        },
      },
    },
  };
  sandboxCtx.window = sandboxCtx;
  sandboxCtx.parent = parentWin;
  sandboxCtx.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };
  sandboxCtx.dispatchEvent = () => true;
  sandboxCtx.requestAnimationFrame = (fn) => {
    fn();
    return 1;
  };
  sandboxCtx.setTimeout = () => 1;

  runInNewContext(scriptMatch[1], sandboxCtx);

  // 1. Posts ready immediately
  assert.deepEqual(posted[0]?.msg, { type: "forma-sandbox:ready" });

  function sendFrom(source, data) {
    for (const fn of listeners.get("message") || []) {
      fn({ source, data });
    }
  }

  // 2. Ignores init from non-parent source
  sendFrom({}, { type: "forma-sandbox:init", token: "bad", html: "<p>evil</p>" });
  assert.equal(rootEl.innerHTML, "");

  // 3. Init mounts html/css, filters capabilities to state/resize, runs js once
  sendFrom(parentWin, {
    type: "forma-sandbox:init",
    token: "tok-run-1",
    html: "<div id='view'>ok</div>",
    css: "#view{color:red}",
    js: `
      window.__resets = [];
      FormaSandbox.onReset(function(s) { window.__resets.push(s); });
      FormaSandbox.saveState({ count: 2 });
      FormaSandbox.resize(480);
    `,
    state: { count: 1 },
    theme: "light",
    capabilities: ["state", "resize", "send", "callTool"],
  });

  assert.equal(rootEl.innerHTML, "<div id='view'>ok</div>");
  assert.equal(styleEl.textContent, "#view{color:red}");
  assert.equal(sandboxCtx.document.documentElement.dataset.theme, "light");
  assert.deepEqual([...sandboxCtx.FormaSandbox.capabilities], ["state", "resize"]);
  assert.equal(appendedScripts.length, 1);
  assert.ok(
    posted.some(
      (p) =>
        p.msg.type === "forma-sandbox:saveState" &&
        p.msg.token === "tok-run-1" &&
        p.msg.state?.count === 2,
    ),
  );
  assert.ok(
    posted.some(
      (p) =>
        p.msg.type === "forma-sandbox:resize" &&
        p.msg.token === "tok-run-1" &&
        p.msg.height === 480,
    ),
  );

  // 4. Duplicate init is ignored (once per mount)
  sendFrom(parentWin, {
    type: "forma-sandbox:init",
    token: "tok-run-2",
    html: "<p>replaced</p>",
    js: "throw new Error('should not run');",
  });
  assert.equal(rootEl.innerHTML, "<div id='view'>ok</div>");
  assert.equal(appendedScripts.length, 1);

  // 5. Reset & state update without recompiling js; wrong token ignored
  sendFrom(parentWin, {
    type: "forma-sandbox:reset",
    token: "wrong-token",
    state: { count: 99 },
  });
  assert.equal(sandboxCtx.__resets.length, 0);

  sendFrom(parentWin, {
    type: "forma-sandbox:reset",
    token: "tok-run-1",
    state: { count: 0 },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(sandboxCtx.__resets)), [{ count: 0 }]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandboxCtx.FormaSandbox.getState())),
    { count: 0 },
  );
  assert.equal(appendedScripts.length, 1);

  sendFrom(parentWin, {
    type: "forma-sandbox:state",
    token: "tok-run-1",
    state: { count: 7 },
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandboxCtx.FormaSandbox.getState())),
    { count: 7 },
  );
  assert.equal(appendedScripts.length, 1);

  // 6. Global error / unhandledrejection report back with active token
  for (const fn of listeners.get("unhandledrejection") || []) {
    fn({ reason: new Error("async failure") });
  }
  assert.ok(
    posted.some(
      (p) =>
        p.msg.type === "forma-sandbox:error" &&
        p.msg.token === "tok-run-1" &&
        p.msg.message.includes("async failure"),
    ),
  );
});

test("P1: rapid save A -> +50ms save B -> immediate pause/reload flushes B, while explicit reset cancels pending", () => {
  let now = 1000;
  const timers = new Map();
  let nextTimerId = 1;
  const committed = [];

  const throttler = createStateThrottler(
    (val) => committed.push(val),
    150,
    {
      now: () => now,
      setTimer: (fn, ms) => {
        const id = nextTimerId++;
        timers.set(id, { fn, due: now + ms });
        return id;
      },
      clearTimer: (id) => timers.delete(id),
    },
  );

  // Save A commits immediately
  assert.equal(throttler.push({ step: "A" }), "immediate");
  assert.deepEqual(committed, [{ step: "A" }]);

  // 50ms later, Save B is queued inside the 150ms throttle window
  now += 50;
  assert.equal(throttler.push({ step: "B" }), "queued");
  assert.deepEqual(committed, [{ step: "A" }]);

  // Immediate Pause or Reload calls flush() -> B MUST be committed synchronously
  assert.equal(throttler.flush(), true);
  assert.deepEqual(committed, [{ step: "A" }, { step: "B" }]);
  assert.equal(timers.size, 0);

  // Explicit reset scenario: Save C queued after 20ms, then cancel() discards C
  now += 20;
  assert.equal(throttler.push({ step: "C" }), "queued");
  throttler.cancel();
  assert.equal(timers.size, 0);
  assert.equal(throttler.flush(), false);
  assert.deepEqual(committed, [{ step: "A" }, { step: "B" }]);
});
