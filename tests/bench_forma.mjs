#!/usr/bin/env node
/**
 * Reproducible microbenchmark suite for Forma v3 (Wave 1 Track W3).
 *
 * Reports cold, warm p50, and warm p95 (ms) for:
 *   1. compileIR (JS runtime)
 *   2. evaluateTree (JS runtime)
 *   3. Tier 1 verifier: cold one-shot subprocess vs persistent Node daemon
 *   4. context_for(): old full-history scan vs new SQL window pushdown
 *      on 24 and 10,000 messages (asserting exact output equality first).
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { compileIR, evaluateTree } from "../src/runtime-core.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const GOLD = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/dsl-v2-golden.json"), "utf8"),
);
const GOLDEN_NODES = GOLD.nodes;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function summarize(coldMs, warmSamples) {
  const sorted = [...warmSamples].sort((a, b) => a - b);
  return {
    coldMs: Number(coldMs.toFixed(3)),
    warmP50Ms: Number(percentile(sorted, 50).toFixed(3)),
    warmP95Ms: Number(percentile(sorted, 95).toFixed(3)),
    iterations: warmSamples.length,
  };
}

function benchJs(fn, warmRuns = 300) {
  const t0 = performance.now();
  fn();
  const coldMs = performance.now() - t0;

  const warm = [];
  for (let i = 0; i < warmRuns; i++) {
    const s = performance.now();
    fn();
    warm.push(performance.now() - s);
  }
  return summarize(coldMs, warm);
}

function findPython() {
  for (const candidate of ["python", "python3"]) {
    const res = spawnSync(candidate, ["--version"], {
      encoding: "utf8",
      stdio: "pipe",
    });
    if (res.status === 0) return candidate;
  }
  throw new Error("Neither 'python' nor 'python3' found in PATH.");
}

const PYTHON_BENCH_SNIPPET = String.raw`
import json
import tempfile
import time
from pathlib import Path
from server import generation, store, verifier

ROOT = Path.cwd()
GOLD = json.loads((ROOT / "tests" / "fixtures" / "dsl-v2-golden.json").read_text(encoding="utf-8"))
NODES = GOLD["nodes"]

def pct(samples, p):
    s = sorted(samples)
    idx = min(len(s) - 1, max(0, int((p / 100.0) * len(s) + 0.999999) - 1))
    return round(s[idx], 3)

def summarize(cold, warm):
    return {
        "coldMs": round(cold, 3),
        "warmP50Ms": pct(warm, 50),
        "warmP95Ms": pct(warm, 95),
        "iterations": len(warm),
    }

# --- 1. Tier 1 verifier: cold one-shot vs persistent daemon ---
verifier.shutdown_daemon()

cold_oneshot_samples = []
for _ in range(5):
    t0 = time.perf_counter()
    rep = verifier.verify_nodes(NODES, use_daemon=False)
    assert rep["ok"] and rep["tier"] == 1
    cold_oneshot_samples.append((time.perf_counter() - t0) * 1000.0)

oneshot_stats = summarize(cold_oneshot_samples[0], cold_oneshot_samples[1:])

t0 = time.perf_counter()
rep = verifier.verify_nodes(NODES, use_daemon=True)
assert rep["ok"] and rep["tier"] == 1
daemon_cold = (time.perf_counter() - t0) * 1000.0

daemon_warm = []
for _ in range(30):
    t0 = time.perf_counter()
    rep = verifier.verify_nodes(NODES, use_daemon=True)
    assert rep["ok"] and rep["tier"] == 1
    daemon_warm.append((time.perf_counter() - t0) * 1000.0)

daemon_stats = summarize(daemon_cold, daemon_warm)
verifier.shutdown_daemon()

# --- 2. context_for(): old full-history scan vs new SQL window pushdown ---
def old_context_for(chat, mid):
    history = [m for m in store.chat_detail(chat)["messages"] if m["id"] != mid][-12:]
    for message in history:
        if "displayNodes" in message:
            message["nodes"] = message["displayNodes"]
    latest = next((m for m in reversed(history) if m["role"] == "assistant" and m["nodes"]), None)
    turns = []
    remaining = 18000
    for m in reversed(history):
        current = not turns
        text = m["text"] if current else m["text"][:2500]
        if m["role"] == "assistant" and m["nodes"]:
            fields = {"state": m["state"], "nodes": m["nodes"]}
            budget = min(9500, remaining - len(text) - 34)
            if store.detect_protocol_version(m["nodes"]) == 2 and len(store.encode(fields)) > budget:
                fields = generation.summarize_v2(m["nodes"], m["state"], budget)
            elif store.detect_protocol_version(m["nodes"]) == 1 and (
                m is not latest or len(store.encode(fields)) > 9500
            ):
                fields["nodes"] = [
                    {
                        "id": n["id"],
                        "type": n["type"],
                        **{k: n["props"][k] for k in ("bind", "label", "title", "default") if k in n["props"]},
                    }
                    for n in m["nodes"][:48]
                ]
            view = store.encode(fields)
            if len(view) <= remaining:
                text += "\nPrevious UI and saved values: " + view
        if not current and len(text) > remaining:
            break
        if text:
            turns.append({"role": m["role"], "content": text})
            remaining -= len(text)
    prior = [n["type"] for n in latest["nodes"]] if latest else []
    return list(reversed(turns)), prior

context_results = {}
sample_v1 = store.encode([
    {"id": "c1", "parent": "root", "type": "card", "props": {"title": "卡片"}},
    {"id": "t1", "parent": "c1", "type": "text", "props": {"text": "内容摘要"}},
])
sample_v2 = store.encode([
    {"id": "p", "parent": "root", "type": "protocol", "props": {"version": 2}},
    {"id": "s", "parent": "root", "type": "state", "props": {"values": {"x": 1}}},
    {"id": "t", "parent": "root", "type": "text", "props": {"text": "{{x}}"}},
])

with tempfile.TemporaryDirectory() as tmp:
    store.init(Path(tmp) / "bench.sqlite3")
    for count, old_runs, new_runs in ((24, 25, 40), (10000, 6, 40)):
        chat = f"bench_{count}"
        rows = []
        for i in range(count):
            mid = f"m_{count}_{i:05d}"
            role = "user" if i % 2 == 0 else "assistant"
            if role == "user":
                rows.append((mid, chat, role, f"问题 {i}", "[]", "{}", "done", float(i)))
            else:
                nodes_json = sample_v2 if (i % 4 == 3) else sample_v1
                state_json = '{"x":1}' if (i % 4 == 3) else '{}'
                rows.append((mid, chat, role, f"回复 {i}", nodes_json, state_json, "done", float(i)))
        with store.db() as c:
            c.execute("INSERT INTO chats(id,title,preset,updated) VALUES(?,?,NULL,?)", (chat, chat, float(count)))
            c.executemany(
                "INSERT INTO messages(id,chat,role,text,nodes,state,status,created) VALUES(?,?,?,?,?,?,?,?)",
                rows,
            )

        exclude_mid = f"m_{count}_{count - 1:05d}"
        # Assert exact equality BEFORE benchmarking or reporting speedup!
        old_out = old_context_for(chat, exclude_mid)
        new_out = generation.context_for(chat, exclude_mid)
        assert old_out == new_out, f"context_for equivalence failed at count={count}!"

        t0 = time.perf_counter()
        old_context_for(chat, exclude_mid)
        old_cold = (time.perf_counter() - t0) * 1000.0
        old_warm = []
        for _ in range(old_runs):
            t0 = time.perf_counter()
            old_context_for(chat, exclude_mid)
            old_warm.append((time.perf_counter() - t0) * 1000.0)

        t0 = time.perf_counter()
        generation.context_for(chat, exclude_mid)
        new_cold = (time.perf_counter() - t0) * 1000.0
        new_warm = []
        for _ in range(new_runs):
            t0 = time.perf_counter()
            generation.context_for(chat, exclude_mid)
            new_warm.append((time.perf_counter() - t0) * 1000.0)

        old_s = summarize(old_cold, old_warm)
        new_s = summarize(new_cold, new_warm)
        speedup = round(old_s["warmP50Ms"] / max(new_s["warmP50Ms"], 0.001), 2)
        context_results[str(count)] = {
            "equal": True,
            "oldFullScan": old_s,
            "newSqlWindow": new_s,
            "warmP50SpeedupX": speedup,
        }

print(json.dumps({
    "tier1Verifier": {
        "oneShot": oneshot_stats,
        "daemon": daemon_stats,
        "warmP50SpeedupX": round(oneshot_stats["warmP50Ms"] / max(daemon_stats["warmP50Ms"], 0.001), 2),
    },
    "contextFor": context_results,
}, ensure_ascii=False))
`;

function benchFirstUsableControl(iterations = 200) {
  const CONTROL_TYPES = new Set([
    "slider", "number", "input", "select", "segments", "radio", "toggle",
    "button", "checkbox", "textarea", "date", "color", "stepper", "rating",
    "list", "countdown", "sandbox-app",
  ]);
  const ndjsonLines = GOLDEN_NODES.map((n) => JSON.stringify(n));
  const measureOnce = () => {
    const t0 = performance.now();
    const acc = [];
    for (const line of ndjsonLines) {
      const node = JSON.parse(line);
      acc.push(node);
      if (CONTROL_TYPES.has(node.type)) {
        const out = evaluateTree({ nodes: acc, state: {} });
        if (out.roots.length > 0) return performance.now() - t0;
      }
    }
    return performance.now() - t0;
  };
  const coldMs = measureOnce();
  const samples = [];
  for (let i = 0; i < iterations; i++) samples.push(measureOnce());
  samples.sort((a, b) => a - b);
  const pct = (p) => samples[Math.min(samples.length - 1, Math.floor(samples.length * p))];
  return {
    coldMs: Number(coldMs.toFixed(3)),
    warmP50Ms: Number(pct(0.5).toFixed(3)),
    warmP95Ms: Number(pct(0.95).toFixed(3)),
    iterations,
  };
}

function main() {
  const compileStats = benchJs(() => compileIR(GOLDEN_NODES), 300);
  const evalStats = benchJs(
    () => evaluateTree({ nodes: GOLDEN_NODES, state: {} }),
    300,
  );
  const firstControlStats = benchFirstUsableControl(200);

  const python = findPython();
  const pyProc = spawnSync(python, ["-c", PYTHON_BENCH_SNIPPET], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (pyProc.status !== 0) {
    console.error("Python benchmark failed:\n" + pyProc.stderr);
    process.exit(1);
  }
  const pyBench = JSON.parse(pyProc.stdout.trim());

  const report = {
    compileIR: compileStats,
    evaluateTree: evalStats,
    firstUsableControl: firstControlStats,
    ...pyBench,
  };

  console.log("=== Forma v3 Microbenchmark Report ===");
  const rows = [
    ["compileIR (JS, golden)", compileStats],
    ["evaluateTree (JS, golden)", evalStats],
    ["firstUsableControl (local NDJSON)", firstControlStats],
    ["Tier 1 verifier (one-shot)", report.tier1Verifier.oneShot],
    ["Tier 1 verifier (daemon)", report.tier1Verifier.daemon],
    ["context_for 24 msgs (old scan)", report.contextFor["24"].oldFullScan],
    ["context_for 24 msgs (SQL win)", report.contextFor["24"].newSqlWindow],
    ["context_for 10k msgs (old scan)", report.contextFor["10000"].oldFullScan],
    ["context_for 10k msgs (SQL win)", report.contextFor["10000"].newSqlWindow],
  ];
  console.log(
    "Benchmark".padEnd(34) +
      "Cold (ms)".padStart(12) +
      "p50 (ms)".padStart(12) +
      "p95 (ms)".padStart(12),
  );
  console.log("-".repeat(70));
  for (const [label, s] of rows) {
    console.log(
      label.padEnd(34) +
        s.coldMs.toFixed(3).padStart(12) +
        s.warmP50Ms.toFixed(3).padStart(12) +
        s.warmP95Ms.toFixed(3).padStart(12),
    );
  }
  console.log("-".repeat(70));
  console.log(
    `Tier 1 daemon speedup (warm p50): ${report.tier1Verifier.warmP50SpeedupX}x`,
  );
  console.log(
    `context_for 24 msgs speedup (warm p50, eq=${report.contextFor["24"].equal}): ${report.contextFor["24"].warmP50SpeedupX}x`,
  );
  console.log(
    `context_for 10,000 msgs speedup (warm p50, eq=${report.contextFor["10000"].equal}): ${report.contextFor["10000"].warmP50SpeedupX}x`,
  );
  console.log("\nJSON:\n" + JSON.stringify(report, null, 2));
}

main();
