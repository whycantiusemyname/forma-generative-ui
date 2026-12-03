/**
 * Real headless Microsoft Edge (CDP) 5-entry end-to-end verification for Forma v3 Wave 1:
 *   1. Built-in #example-physics (status="example"): real verifier report -> iframe mounts with
 *      sandbox="allow-scripts" (no allow-same-origin), isolation (parent.document/localStorage/fetch blocked),
 *      interactive ball drop persists via PATCH /state & survives full reload, Pause/Unload unmounts iframe & resumes.
 *   2. Generated sandbox-app (status="done"): real verifier report mounts iframe; tampered sourceHash blocks iframe.
 *   3. Missing-Node downgrade (sandboxCompile="skipped"): blocks iframe & shows diagnostic/read-only view.
 *   4. Retry/Repair content revision: stale revision=1 PATCH returns HTTP 409 without mutating DB.
 *   5. Mixed DSL v2 + sandbox-app (hasDslDynamic=true): both defaultEval and sandboxCompile pass & render live.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];
const BROWSER = EDGE_CANDIDATES.find((p) => existsSync(p));
if (!BROWSER) {
  console.error("No Microsoft Edge browser found for v3 E2E regression.");
  process.exit(2);
}

const PORT = 8778;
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
    this.contexts = new Map(); // frameId -> default executionContextId
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.method === "Runtime.executionContextCreated") {
        const ctx = msg.params?.context;
        if (ctx?.auxData?.isDefault && ctx.auxData.frameId) {
          this.contexts.set(ctx.auxData.frameId, ctx.id);
        }
      } else if (msg.method === "Runtime.executionContextDestroyed") {
        const gone = msg.params?.executionContextId;
        for (const [fid, cid] of this.contexts) {
          if (cid === gone) this.contexts.delete(fid);
        }
      } else if (msg.method === "Runtime.executionContextsCleared") {
        this.contexts.clear();
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}, sessionId = undefined) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }
  async eval(expression, target = undefined) {
    const params = {
      expression,
      awaitPromise: true,
      returnByValue: true,
    };
    const sessionId = typeof target === "object" && target ? target.sessionId : undefined;
    const contextId = typeof target === "number" ? target : target?.contextId;
    if (contextId != null) params.contextId = contextId;
    const res = await this.send("Runtime.evaluate", params, sessionId);
    if (res.exceptionDetails) {
      throw new Error(
        "Page exception: " +
          (res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text),
      );
    }
    return res.result?.value;
  }
  async waitFor(fnExpr, timeoutMs = 12000, target = undefined) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await this.eval(`Boolean(${fnExpr})`, target);
        if (val) return;
      } catch {}
      await sleep(120);
    }
    throw new Error(`Timed out waiting for DOM predicate: ${fnExpr}`);
  }
  async waitForSandboxContext(timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      // Check OOPIF iframe targets first (opaque-origin sandbox="allow-scripts" runs out-of-process!)
      const { targetInfos } = await this.send("Target.getTargets");
      const iframeTarget = (targetInfos || []).find(
        (t) =>
          (t.type === "iframe" || t.type === "page") &&
          (t.url || "").includes("/sandbox/runner.html"),
      );
      if (iframeTarget) {
        const { sessionId } = await this.send("Target.attachToTarget", {
          targetId: iframeTarget.targetId,
          flatten: true,
        });
        await this.send("Runtime.enable", {}, sessionId);
        return { sessionId };
      }
      // Fallback for in-process child frames
      const { frameTree } = await this.send("Page.getFrameTree");
      const child = (frameTree.childFrames || []).find((c) =>
        (c.frame?.url || "").includes("/sandbox/runner.html"),
      );
      if (child) {
        const cid = this.contexts.get(child.frame.id);
        if (cid != null) return { frameId: child.frame.id, contextId: cid };
      }
      await sleep(120);
    }
    throw new Error("Timed out waiting for /sandbox/runner.html iframe context");
  }
  close() {
    this.ws.close();
  }
}

async function seedV3Fixtures(dataDir) {
  const py = `
import json, time
from pathlib import Path
from server import store, verifier

store.init(Path(${JSON.stringify(dataDir)}) / "forma.sqlite3")
store.open_example("physics")

# 2a. Verified generated sandbox-app (status="done")
good_nodes = [
  {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
  {"id": "gen_sim", "parent": "root", "type": "sandbox-app", "props": {
    "title": "已验生成沙箱",
    "summary": "生成完成后通过 Tier 2 验证才运行",
    "height": 240,
    "bind": "genState",
    "capabilities": ["state", "resize"],
    "initialState": {"clicks": 0},
    "html": "<div id='box'><button id='incBtn' type='button'>+1</button><span id='val'>0</span></div>",
    "css": "body{margin:0;padding:12px;background:#18181b;color:#ededed;font:14px sans-serif;}",
    "js": "(function(){const st=Object.assign({clicks:0},window.FormaSandbox.getState()||{});const v=document.getElementById('val');v.textContent=String(st.clicks);document.getElementById('incBtn').onclick=function(){st.clicks+=1;v.textContent=String(st.clicks);window.FormaSandbox.saveState(st);};})();"
  }}
]
good_report = verifier.verify_nodes(good_nodes, revision=1)
assert good_report["ok"] and good_report["coverage"]["sandboxCompile"] == "pass", good_report

# 2b. Tampered source (hash mismatch)
tampered_nodes = json.loads(json.dumps(good_nodes))
tampered_nodes[1]["props"]["js"] += " // tampered"

# 3. Missing-Node downgrade report (sandboxCompile="skipped")
nonode_report = verifier.verify_nodes(good_nodes, revision=1, node_cmd=None)
assert not nonode_report["ok"] and nonode_report["coverage"]["sandboxCompile"] == "skipped", nonode_report

# 5. Mixed DSL v2 + sandbox-app
mixed_nodes = [
  {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
  {"id": "st", "parent": "root", "type": "state", "props": {"values": {"label": "混合实验"}}},
  {"id": "hdr", "parent": "root", "type": "text", "props": {"text": "当前标题：{{label}}"}},
  good_nodes[1],
]
mixed_report = verifier.verify_nodes(mixed_nodes, revision=1)
assert mixed_report["ok"] and mixed_report["hasDslDynamic"] and mixed_report["coverage"]["defaultEval"] == "pass" and mixed_report["coverage"]["sandboxCompile"] == "pass", mixed_report

ts = time.time()
with store.db() as c:
  for cid, title, mid, nodes, report, rev in [
    ("chat-v3-good", "V3 Verified Done", "m-v3-good", good_nodes, good_report, 1),
    ("chat-v3-tampered", "V3 Tampered Hash", "m-v3-tampered", tampered_nodes, good_report, 1),
    ("chat-v3-nonode", "V3 No Node", "m-v3-nonode", good_nodes, nonode_report, 1),
    ("chat-v3-mixed", "V3 Mixed", "m-v3-mixed", mixed_nodes, mixed_report, 1),
  ]:
    c.execute("INSERT INTO chats VALUES(?,?,NULL,?)", (cid, title, ts))
    c.execute("INSERT INTO messages(id,chat,role,text,status,created) VALUES(?,?,?,?,?,?)", (mid + "-u", cid, "user", title, "done", ts))
    c.execute(
      "INSERT INTO messages(id,chat,role,text,nodes,state,status,created,revision,verify) VALUES(?,?,?,?,?,'{}','done',?,?,?)",
      (mid, cid, "assistant", title, store.encode(nodes), ts, rev, store.encode(report)),
    )

# 4. Stale revision fixture (revision already bumped to 2)
with store.db() as c:
  c.execute("INSERT INTO chats VALUES('chat-v3-rev','V3 Revision',NULL,?)", (ts,))
  c.execute("INSERT INTO messages(id,chat,role,text,status,created) VALUES('m-v3-rev-u','chat-v3-rev','user','rev','done',?)", (ts,))
  c.execute(
    "INSERT INTO messages(id,chat,role,text,nodes,state,status,created,revision,verify) VALUES('m-v3-rev','chat-v3-rev','assistant','rev',?,?,'done',?,2,?)",
    (store.encode(good_nodes), store.encode({"genState": {"clicks": 7}}), ts, store.encode(verifier.verify_nodes(good_nodes, revision=2))),
  )
`;
  const proc = spawn("python", ["-c", py], { stdio: "inherit" });
  const code = await new Promise((r) => proc.on("close", r));
  assert.equal(code, 0, "Failed to seed v3 E2E fixtures");
}

function startMockOpenAIServer() {
  let callCount = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      callCount += 1;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      const emit = (obj) => res.write("data: " + JSON.stringify(obj) + "\n\n");
      const intro = JSON.stringify({ type: "intro", text: callCount === 1 ? "初版生成中…" : "修复后生成完成。" });
      const proto = JSON.stringify({ id: "p", parent: "root", type: "protocol", props: { version: 2 } });
      const badSandbox = JSON.stringify({
        id: "live_sim",
        parent: "root",
        type: "sandbox-app",
        props: {
          title: "流式修复沙箱",
          summary: "初版带语法错触发自动修复",
          height: 220,
          bind: "liveState",
          capabilities: ["state", "resize"],
          initialState: { clicks: 0 },
          html: "<div id='liveRoot'>broken</div>",
          js: "function broken( { return 1;",
        },
      });
      const goodSandbox = JSON.stringify({
        id: "live_sim",
        parent: "root",
        type: "sandbox-app",
        props: {
          title: "流式修复沙箱",
          summary: "修复后含浮点与数字键初始状态并自动挂载",
          height: 220,
          bind: "liveState",
          capabilities: ["state", "resize"],
          initialState: { clicks: 0, ratio: 1.0, eps: 1e-7, map: { "2": "a", "10": "b" } },
          html: "<div id='liveRoot'><span id='liveReady'>REPAIRED_OK</span><span id='liveClicks'>0</span><button id='liveInc' type='button'>+1</button></div>",
          css: "body{margin:0;padding:12px;background:#18181b;color:#ededed;font:14px sans-serif;}",
          js: "(function(){const st=Object.assign({clicks:0},window.FormaSandbox.getState()||{});const el=document.getElementById('liveClicks');el.textContent=String(st.clicks);document.getElementById('liveInc').onclick=function(){st.clicks+=1;el.textContent=String(st.clicks);window.FormaSandbox.saveState(st);};})();",
        },
      });

      const lines = callCount === 1 ? [intro, proto, badSandbox] : [intro, proto, goodSandbox];
      for (let i = 0; i < lines.length; i++) {
        emit({ type: "response.output_text.delta", delta: lines[i] + "\n" });
        // Pause during round 1 streaming so browser can observe streaming state with 0 iframes
        if (callCount === 1 && i === 1) await sleep(350);
      }
      emit({
        type: "response.completed",
        response: { status: "completed", usage: { input_tokens: 42 } },
      });
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, port, getCalls: () => callCount });
    });
  });
}

async function run() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "forma-v3-e2e-data-"));
  const edgeProfile = await mkdtemp(path.join(tmpdir(), "forma-v3-e2e-edge-"));
  const mockAI = await startMockOpenAIServer();
  const serverProc = spawn(
    "python",
    ["serve.py", "--port", String(PORT), "--data-dir", dataDir],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        FORMA_PROVIDER: "openai",
        OPENAI_API_KEY: "mock-key-v3-e2e",
        OPENAI_MODEL: "mock-v3-model",
        OPENAI_BASE_URL: `http://127.0.0.1:${mockAI.port}/v1`,
      },
    },
  );
  let edgeProc;
  let cdp;
  try {
    await waitForHttp(`${BASE}/api/bootstrap`);
    await seedV3Fixtures(dataDir);

    const debugPort = 9244;
    edgeProc = spawn(
      BROWSER,
      [
        "--headless=new",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${edgeProfile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        `${BASE}/#example-physics`,
      ],
      { stdio: ["ignore", "ignore", "ignore"] },
    );

    const targetsRes = await waitForHttp(`http://127.0.0.1:${debugPort}/json`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === "page");
    assert.ok(pageTarget?.webSocketDebuggerUrl, "No CDP page target found");

    cdp = new CDP(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    // ------------------------------------------------------------------
    // ENTRY 1: Built-in #example-physics (status="example")
    // ------------------------------------------------------------------
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`);
    const iframeAttrs = await cdp.eval(`(() => {
      const f = document.querySelector('iframe.sandbox-app-frame');
      return { src: f.getAttribute('src'), sandbox: f.getAttribute('sandbox'), ref: f.getAttribute('referrerpolicy') };
    })()`);
    assert.equal(iframeAttrs.src, "/sandbox/runner.html");
    assert.equal(iframeAttrs.sandbox, "allow-scripts");
    assert.equal(iframeAttrs.ref, "no-referrer");

    const sb = await cdp.waitForSandboxContext();
    await cdp.waitFor(`document.getElementById('ballCount')?.textContent === '8'`, 10000, sb);

    // Verify real browser isolation: parent.document, localStorage, and fetch('/api/bootstrap') MUST fail
    const isolation = await cdp.eval(
      `(async () => {
        let parentBlocked = false;
        try { void window.parent.document.title; } catch { parentBlocked = true; }
        let storageBlocked = false;
        try { void window.localStorage.getItem('x'); } catch { storageBlocked = true; }
        let fetchBlocked = false;
        try { await fetch('/api/bootstrap'); } catch { fetchBlocked = true; }
        const sentinel = document.querySelector('.sim-shell')?.getAttribute('data-sentinel');
        return { parentBlocked, storageBlocked, fetchBlocked, sentinel };
      })()`,
      sb,
    );
    assert.equal(isolation.parentBlocked, true, "parent.document must be blocked");
    assert.equal(isolation.storageBlocked, true, "localStorage must be blocked");
    assert.equal(isolation.fetchBlocked, true, "fetch must be blocked by sandbox CSP/opaque origin");
    assert.equal(isolation.sentinel, "{{literal}}", "literal {{literal}} must survive round-trip");

    // Interactive action inside sandbox -> persists via PATCH -> survives full page reload
    await cdp.eval(`document.getElementById('dropBtn').click()`, sb);
    await cdp.waitFor(`document.getElementById('ballCount')?.textContent === '9'`, 5000, sb);
    // Wait for 150ms sandbox throttle + 160ms api.js queue flush
    await sleep(650);
    const chatAfterDrop = await (await fetch(`${BASE}/api/chats/example-physics`)).json();
    const physicsMsg = chatAfterDrop.messages.find((m) => m.role === "assistant");
    assert.equal(physicsMsg.state.simState?.count, 9, "ball drop state must persist to SQLite");

    // Full browser reload recovery
    await cdp.send("Page.reload", { ignoreCache: true });
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`);
    const sbAfterReload = await cdp.waitForSandboxContext();
    await cdp.waitFor(`document.getElementById('ballCount')?.textContent === '9'`, 10000, sbAfterReload);

    // Pause / Unload removes iframe immediately; Resume remounts iframe
    await cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="暂停并卸载沙箱"]');
      if (!btn) throw new Error('Pause/Unload button not found');
      btn.click();
    })()`);
    await cdp.waitFor(`!document.querySelector('iframe.sandbox-app-frame')`);
    await cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="恢复运行沙箱"]');
      if (!btn) throw new Error('Resume button not found');
      btn.click();
    })()`);
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`);
    console.log("PASS Entry 1: #example-physics isolation, persistence, reload recovery & pause/resume");

    // ------------------------------------------------------------------
    // ENTRY 2a: Verified generated sandbox-app (status="done") mounts
    // ------------------------------------------------------------------
    await cdp.eval(`window.location.hash = '#chat-v3-good'`);
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`);
    const sbGood = await cdp.waitForSandboxContext();
    await cdp.waitFor(`document.getElementById('val')?.textContent === '0'`, 10000, sbGood);
    console.log("PASS Entry 2a: Verified status='done' sandbox-app mounts");

    // ------------------------------------------------------------------
    // ENTRY 2b: Tampered source hash blocks iframe & shows read-only source
    // ------------------------------------------------------------------
    await cdp.eval(`window.location.hash = '#chat-v3-tampered'`);
    await cdp.waitFor(`document.body.innerText.includes('源码不一致')`);
    const tamperedFrames = await cdp.eval(`document.querySelectorAll('iframe.sandbox-app-frame').length`);
    assert.equal(tamperedFrames, 0, "Tampered sourceHash must mount 0 iframes");
    console.log("PASS Entry 2b: Tampered sourceHash blocks iframe");

    // ------------------------------------------------------------------
    // ENTRY 3: Missing-Node downgrade (sandboxCompile="skipped") blocks iframe
    // ------------------------------------------------------------------
    await cdp.eval(`window.location.hash = '#chat-v3-nonode'`);
    await cdp.waitFor(`document.body.innerText.includes('校验未通过') || document.body.innerText.includes('必检跳过')`);
    const nonodeFrames = await cdp.eval(`document.querySelectorAll('iframe.sandbox-app-frame').length`);
    assert.equal(nonodeFrames, 0, "Missing-Node skipped compile must mount 0 iframes");
    console.log("PASS Entry 3: Missing-Node downgrade blocks iframe");

    // ------------------------------------------------------------------
    // ENTRY 4: Stale revision PATCH returns HTTP 409 and leaves DB untouched
    // ------------------------------------------------------------------
    const staleRes = await fetch(`${BASE}/api/messages/m-v3-rev/state`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ revision: 1, changes: { genState: { clicks: 999 } } }),
    });
    assert.equal(staleRes.status, 409, "Stale revision PATCH must return 409");
    const staleBody = await staleRes.json();
    assert.equal(staleBody.code, "stale_revision");
    assert.equal(staleBody.revision, 2);
    const revChat = await (await fetch(`${BASE}/api/chats/chat-v3-rev`)).json();
    assert.equal(revChat.messages.find((m) => m.id === "m-v3-rev").state.genState.clicks, 7);
    console.log("PASS Entry 4: Stale revision PATCH returns 409 without mutating DB");

    // ------------------------------------------------------------------
    // ENTRY 5: Mixed DSL v2 + sandbox-app both pass & render live
    // ------------------------------------------------------------------
    await cdp.eval(`window.location.hash = '#chat-v3-mixed'`);
    await cdp.waitFor(`document.body.innerText.includes('当前标题：混合实验') && document.querySelector('iframe.sandbox-app-frame')`);
    console.log("PASS Entry 5: Mixed DSL v2 + sandbox-app renders live after dual verification");

    // ------------------------------------------------------------------
    // ENTRY 6: Rapid saves (<50ms) + immediate Pause/Unload flushes last edit B
    // ------------------------------------------------------------------
    await cdp.eval(`window.location.hash = '#example-physics'`);
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`);
    const sbRapid = await cdp.waitForSandboxContext();
    await cdp.waitFor(`document.getElementById('ballCount')?.textContent === '9'`, 10000, sbRapid);
    // Rapidly click dropBtn twice within ~30ms (9 -> 10 immediate, 10 -> 11 queued in 150ms throttler)
    await cdp.eval(`document.getElementById('dropBtn').click()`, sbRapid);
    await sleep(30);
    await cdp.eval(`document.getElementById('dropBtn').click()`, sbRapid);
    // IMMEDIATELY click Pause/Unload while B is still inside the 150ms throttle window!
    await cdp.eval(`document.querySelector('button[aria-label="暂停并卸载沙箱"]').click()`);
    await cdp.waitFor(`!document.querySelector('iframe.sandbox-app-frame')`);
    await sleep(400);
    const chatAfterRapid = await (await fetch(`${BASE}/api/chats/example-physics`)).json();
    const rapidMsg = chatAfterRapid.messages.find((m) => m.role === "assistant");
    assert.equal(rapidMsg.state.simState?.count, 11, "Rapid second save B must be flushed before pause/unload");
    await cdp.send("Page.reload", { ignoreCache: true });
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`);
    const sbAfterRapidReload = await cdp.waitForSandboxContext();
    await cdp.waitFor(`document.getElementById('ballCount')?.textContent === '11'`, 10000, sbAfterRapidReload);
    console.log("PASS Entry 6: Rapid save A -> +30ms save B -> immediate Pause flushed B and survived reload");

    // ------------------------------------------------------------------
    // ENTRY 7: Legacy localStorage plain patch migration on real page boot
    // ------------------------------------------------------------------
    await cdp.eval(`(() => {
      localStorage.setItem('forma.pending.m-v3-good', JSON.stringify({ genState: { clicks: 5 } }));
      localStorage.setItem('forma.pending.m-v3-rev', JSON.stringify({ genState: { clicks: 888 } }));
    })()`);
    await cdp.send("Page.reload", { ignoreCache: true });
    await sleep(600);
    const goodAfterMig = await (await fetch(`${BASE}/api/chats/chat-v3-good`)).json();
    const revAfterMig = await (await fetch(`${BASE}/api/chats/chat-v3-rev`)).json();
    assert.equal(goodAfterMig.messages.find((m) => m.id === "m-v3-good").state.genState?.clicks, 5, "Legacy patch should replay on rev=1");
    assert.equal(revAfterMig.messages.find((m) => m.id === "m-v3-rev").state.genState?.clicks, 7, "Legacy patch must NOT overwrite rev=2");
    console.log("PASS Entry 7: Legacy localStorage patch replayed on rev=1 and blocked (409) on rev=2");

    // ------------------------------------------------------------------
    // ENTRY 8: Real browser-initiated generation -> streaming placeholder (0 iframe)
    //          -> Tier 2 auto-repair (rev 1->2) -> float/numeric-key initialState -> first mount!
    // ------------------------------------------------------------------
    await cdp.eval(`window.location.hash = '#new'`);
    await cdp.waitFor(`document.querySelector('textarea')`);
    await cdp.eval(`(() => {
      const ta = document.querySelector('textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '生成一个离线物理沙箱演示');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="发送"], button[type="submit"], .send');
      if (!btn) throw new Error('Send button not found');
      btn.click();
    })()`);
    // While round 1 is streaming, verify ZERO sandbox iframes mount prematurely
    await cdp.waitFor(`document.body.innerText.includes('初版生成中') || document.body.innerText.includes('流式修复沙箱')`, 8000);
    const duringStreamFrames = await cdp.eval(`document.querySelectorAll('iframe.sandbox-app-frame').length`);
    assert.equal(duringStreamFrames, 0, "Zero sandbox iframes allowed while streaming / before verification");
    // Wait for Tier 2 repair (round 2) to finish, verify, and mount live for the first time
    await cdp.waitFor(`document.querySelector('iframe.sandbox-app-frame')`, 15000);
    const sbLive = await cdp.waitForSandboxContext();
    await cdp.waitFor(`document.getElementById('liveReady')?.textContent === 'REPAIRED_OK'`, 10000, sbLive);
    assert.equal(mockAI.getCalls(), 2, "Must have executed exactly 1 initial round + 1 bounded repair round");
    // Verify saved message has revision === 2 and float/numeric-key initialState passed canonical hash gate!
    const liveChatId = await cdp.eval(`window.location.hash.slice(1)`);
    const liveChat = await (await fetch(`${BASE}/api/chats/${liveChatId}`)).json();
    const liveMsg = liveChat.messages.find((m) => m.role === "assistant");
    assert.equal(liveMsg.revision, 2);
    assert.equal(liveMsg.verify?.ok, true);
    assert.equal(liveMsg.verify?.revision, 2);
    console.log("PASS Entry 8: Browser-initiated generate -> 0-iframe streaming -> 1-shot repair (rev 2) -> float/numeric-key hash pass -> first mount!");

    console.log("\nALL 8 REAL EDGE V3 E2E ENTRIES PASSED!");
  } finally {
    try { mockAI?.server?.close(); } catch {}
    try { cdp?.close(); } catch {}
    try { edgeProc?.kill(); } catch {}
    try { serverProc?.kill(); } catch {}
    await sleep(300);
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    await rm(edgeProfile, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
