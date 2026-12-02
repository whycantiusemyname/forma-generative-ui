/**
 * Real headless Microsoft Edge (CDP) DOM regression for DSL v2:
 *   - M3: Card toolbar reset on #example-sensors sends only declared writable keys (HTTP 200),
 *         persists across page reload, and leaves subsequent form submission unblocked.
 *   - M4: v2 <form> with on.submit re-validates submitter business disabled condition against
 *         latest synchronous state even when Enter/submit fires before Worker updates DOM.
 *   - Controlled text input during IME composition and native Enter submission.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];
const BROWSER = EDGE_CANDIDATES.find((p) => existsSync(p));
if (!BROWSER) {
  console.error("No Microsoft Edge browser found for real DOM regression.");
  process.exit(2);
}

const PORT = 8776;
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        "Page exception: " +
          (res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text),
      );
    }
    return res.result?.value;
  }
  async waitFor(fnExpr, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await this.eval(`Boolean(${fnExpr})`);
      if (val) return;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for DOM predicate: ${fnExpr}`);
  }
  close() {
    this.ws.close();
  }
}

async function seedV2FormChat(dataDir) {
  const py = `
import json, sqlite3, time
from pathlib import Path
conn = sqlite3.connect(Path(${JSON.stringify(dataDir)}) / "forma.sqlite3")
ts = time.time()
nodes = [
  {"id":"p","parent":"root","type":"protocol","props":{"version":2}},
  {"id":"st","parent":"root","type":"state","props":{"values":{"note":"abcdef"}}},
  {"id":"card","parent":"root","type":"card","props":{"title":"v2 表单回归"}},
  {"id":"f1","parent":"card","type":"form","props":{"on":{"submit":{"op":"send","message":"提交：{{note}}"}}}},
  {"id":"f1_in","parent":"f1","type":"input","props":{"label":"备注","required":True,"value":"{{note}}","on":{"change":{"op":"set","target":"note","value":"{{$value}}"}}}},
  {"id":"f1_btn","parent":"f1","type":"button","props":{"label":"提交","submit":True,"disabled":"{{len(trim(note)) < 5}}"}}
]
conn.execute("INSERT INTO chats VALUES('chat-m4','M4 Form Test',NULL,?)", (ts,))
conn.execute("INSERT INTO messages(id,chat,role,text,status,created) VALUES('m4-u','chat-m4','user','测试表单','done',?)", (ts,))
conn.execute("INSERT INTO messages(id,chat,role,text,nodes,state,status,created) VALUES('m4-a','chat-m4','assistant','请提交表单',?,'{}','done',?)", (json.dumps(nodes, ensure_ascii=False), ts))
conn.commit()
conn.close()
`;
  const proc = spawn("python", ["-c", py], { stdio: "inherit" });
  const code = await new Promise((r) => proc.on("close", r));
  assert.equal(code, 0, "Failed to seed M4 test chat");
}

const workDir = await mkdtemp(path.join(tmpdir(), "forma-dom-"));
const dataDir = path.join(workDir, "data");
const profileDir = path.join(workDir, "edge-profile");

const server = spawn(
  "python",
  ["serve.py", "--port", String(PORT), "--data-dir", dataDir],
  { stdio: "pipe" },
);
let browser;
let cdp;

try {
  await waitForHttp(`${BASE}/api/bootstrap`);
  await seedV2FormChat(dataDir);

  browser = spawn(
    BROWSER,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      `${BASE}/#example-sensors`,
    ],
    { stdio: "pipe" },
  );

  let target;
  const deadline = Date.now() + 15000;
  while (!target && Date.now() < deadline) {
    const portInfo = await readFile(path.join(profileDir, "DevToolsActivePort"), "utf8")
      .catch(() => "");
    const port = Number(portInfo.split("\n")[0]);
    if (port) {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = pages.find(p => p.type === "page" && p.url.startsWith(BASE));
    }
    if (!target) await sleep(100);
  }
  assert.ok(target, "Edge did not open the sensor example");
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  // --- M3: Real DOM card toolbar reset on #example-sensors ---
  await cdp.waitFor(
    `document.querySelector('[data-node="sensor_card::s1"]') && document.querySelector('[data-node="threshold_slider"] input[type="range"]')`,
  );

  // Instrument fetch to record PATCH /state statuses and payloads
  await cdp.eval(`(() => {
    window.__patches = [];
    const orig = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const res = await orig(url, opts);
      if (String(url).includes('/state') && opts?.method === 'PATCH') {
        window.__patches.push({ url: String(url), status: res.status, body: JSON.parse(opts.body) });
      }
      return res;
    };
  })()`);

  // Change threshold slider to 85
  await cdp.eval(`(() => {
    const input = document.querySelector('[data-node="threshold_slider"] input[type="range"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '85');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  await cdp.waitFor(`window.__patches.length >= 1`);
  const firstPatch = await cdp.eval(`window.__patches[0]`);
  assert.equal(firstPatch.status, 200, "Threshold slider PATCH should be 200");
  assert.equal(firstPatch.body.changes.threshold, 85);

  // Click card toolbar reset button (NOT the explicit op:"reset" button!)
  await cdp.eval(`(() => {
    const btn = document.querySelector('[data-node="root_card"] > .widget-card > .widget-tools button[aria-label="重置参数"]');
    if (!btn) throw new Error('Card toolbar reset button not found');
    btn.click();
  })()`);

  await cdp.waitFor(`window.__patches.length >= 2`);
  const resetPatch = await cdp.eval(`window.__patches[1]`);
  assert.equal(
    resetPatch.status,
    200,
    `Card toolbar reset PATCH must be 200, got ${resetPatch.status} with keys ${Object.keys(resetPatch.body.changes)}`,
  );
  for (const k of Object.keys(resetPatch.body.changes)) {
    assert.ok(
      ["threshold", "filter", "draftName", "sensors"].includes(k),
      `Unexpected undeclared key in card toolbar reset patch: ${k}`,
    );
  }
  assert.equal(resetPatch.body.changes.threshold, 60);

  // Reload page and confirm threshold restored to 60 in both DOM and DB
  await cdp.send("Page.reload");
  await cdp.waitFor(
    `document.querySelector('[data-node="threshold_slider"] input[type="range"]')?.value === '60'`,
  );
  const chatRes = await (await fetch(`${BASE}/api/chats/example-sensors`)).json();
  const sensorMsg = chatRes.messages.findLast((m) => m.role === "assistant");
  assert.equal(sensorMsg.state.threshold, 60);
  console.log("PASS M3 real Edge DOM: card toolbar reset -> HTTP 200 -> reload -> threshold=60 verified");

  // --- M4: Real DOM v2 form on.submit + immediate submit before Worker disables button ---
  await cdp.send("Page.navigate", { url: `${BASE}/#chat-m4` });
  await cdp.waitFor(
    `document.querySelector('[data-node="f1_in"] input') && document.querySelector('[data-node="f1_btn"] button')?.disabled === false`,
  );

  // Spy on /api/generate calls
  const installSpy = () => cdp.eval(`(() => {
    window.__stateRequests = [];
    window.__generates = [];
    const orig = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      if (opts?.method === 'PATCH' && String(url).includes('/state')) {
        window.__stateRequests.push(JSON.parse(opts.body).changes);
      }
      if (String(url).includes('/api/generate')) {
        window.__generates.push(JSON.parse(opts.body));
        return new Response(JSON.stringify({ error: 'intercepted-for-test' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return orig(url, opts);
    };
  })()`);

  await installSpy();

  // Synchronously type non-empty "abc" (passes HTML required, violates len(trim(note)) < 5)
  // AND immediately call form.requestSubmit(submitButton) in the SAME tick before Worker updates DOM!
  const m4Blocked = await cdp.eval(`(() => {
    const input = document.querySelector('[data-node="f1_in"] input');
    const form = document.querySelector('[data-node="f1"] form');
    const btn = document.querySelector('[data-node="f1_btn"] button');
    const wasEnabled = !btn.disabled;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'abc');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.requestSubmit(btn);
    return { wasEnabled };
  })()`);
  assert.equal(m4Blocked.wasEnabled, true, "Button was still enabled in DOM when racing submit");
  await sleep(400);
  const blockedCount = await cdp.eval(`window.__generates.length`);
  assert.equal(blockedCount, 0, "M4: racing submit with invalid business state must NOT call /api/generate");
  const toastText = await cdp.eval(`document.querySelector('.toast')?.textContent || document.body.innerText`);
  assert.match(toastText, /不能提交|检查/, "M4: user should see clear blocked submission notice");

  // Now type valid "abcdefg", wait for button enabled, and submit -> MUST call /api/generate!
  await cdp.eval(`(() => {
    const input = document.querySelector('[data-node="f1_in"] input');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'abcdefg');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelector('[data-node="f1_btn"] button')?.disabled === false`);
  await cdp.eval(`(() => {
    const form = document.querySelector('[data-node="f1"] form');
    const btn = document.querySelector('[data-node="f1_btn"] button');
    form.requestSubmit(btn);
  })()`);
  await cdp.waitFor(`window.__generates.length === 1`);
  const sentPrompt = await cdp.eval(`window.__generates[0].prompt`);
  assert.equal(sentPrompt, "提交：abcdefg");
  console.log("PASS M4 real Edge DOM: racing v2 on.submit blocked when business rule fails, succeeds when valid");
  // Start a fresh document after the intercepted requestSubmit turn.
  await cdp.send("Page.navigate", { url: BASE + "/?physical=1#chat-m4" });
  const input = `document.querySelector('[data-node="f1_in"] input')`;
  const button = `document.querySelector('[data-node="f1_btn"] button')`;
  await cdp.waitFor(input);
  await installSpy();
  async function selectInput() {
    await cdp.eval(`${input}.focus(); ${input}.select()`);
  }
  async function enter() {
    for (const type of ["rawKeyDown", "char", "keyUp"]) {
      await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter",
        windowsVirtualKeyCode: 13, ...(type === "char" ? { text: "\r" } : {}) });
    }
  }

  await selectInput();
  await cdp.eval(`window.__composition = [];
    for (const type of ["compositionstart", "compositionend"]) {
      ${input}.addEventListener(type, () => window.__composition.push(type));
    }`);
  for (const text of ["chuan", "chuanganqi"]) {
    await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await sleep(400); // Longer than the state PATCH debounce.
    assert.equal(await cdp.eval(`${input}.value`), text);
    assert.deepEqual(await cdp.eval("window.__stateRequests"), []);
  }
  await cdp.send("Input.insertText", { text: "传感器备注" });
  await cdp.waitFor("window.__stateRequests.length >= 1");
  await sleep(400);
  assert.deepEqual(await cdp.eval("window.__composition"), ["compositionstart", "compositionend"]);
  assert.deepEqual(await cdp.eval("window.__stateRequests"), [{ note: "传感器备注" }]);
  assert.equal(await cdp.eval(`${input}.value`), "传感器备注");
  console.log("PASS Edge IME: composition retained pinyin and issued one final Chinese PATCH");

  await selectInput();
  await cdp.send("Input.insertText", { text: "abc" });
  await cdp.waitFor(`${button}.disabled`);
  await enter();
  await sleep(400);
  assert.deepEqual(await cdp.eval("window.__generates"), []);
  await selectInput();
  await cdp.send("Input.insertText", { text: "中文合法备注" });
  await cdp.waitFor(`!${button}.disabled`);
  await enter();
  await cdp.waitFor("window.__generates.length >= 1");
  await sleep(400);
  assert.deepEqual(await cdp.eval("window.__generates.map(r => r.prompt)"), ["提交：中文合法备注"]);
  console.log("PASS Edge physical Enter: blocked invalid note and submitted valid Chinese note exactly once");

} finally {
  cdp?.close();
  browser?.kill();
  server?.kill();
  await sleep(300);
  await rm(workDir, { recursive: true, force: true }).catch(() => {});
}
