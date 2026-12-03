import vm from "node:vm";
import readline from "node:readline";
import { readFileSync } from "node:fs";
import { compileIR, evaluateTree, executeAction } from "../src/runtime-core.js";
import { sandboxSourceHash } from "../src/sandbox-contract.js";
import { canonical } from "../src/variants.js";

const SIDE_EFFECT_OPS = new Set([
  "send",
  "callTool",
  "openUrl",
  "copy",
  "openEntityDetail",
]);

const WRITE_TARGET_OPS = new Set([
  "set",
  "toggle",
  "push",
  "remove",
  "update",
]);

function walkActions(actions, fn) {
  const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
  for (const action of list) {
    if (!action || typeof action !== "object") continue;
    fn(action);
    if (action.op === "if") {
      if (action.then !== undefined) walkActions(action.then, fn);
      if (action.else !== undefined) walkActions(action.else, fn);
    }
  }
}

function hasSideEffectOp(actions) {
  let found = false;
  walkActions(actions, (action) => {
    if (SIDE_EFFECT_OPS.has(action.op)) found = true;
  });
  return found;
}

function flattenVisible(roots, out = []) {
  for (const node of roots || []) {
    if (!node || typeof node !== "object") continue;
    if (node.props?.visible === false) continue;
    out.push(node);
    if (Array.isArray(node.children) && node.children.length) {
      flattenVisible(node.children, out);
    }
  }
  return out;
}

function sampleEventValue(inst, eventName) {
  if (eventName !== "change") return undefined;
  const props = inst.props || {};
  const kind = canonical(inst.type);
  if (kind === "plot-surface") {
    return { x: 50, y: 50 };
  }
  if (kind === "toggle" || kind === "checkbox" || kind === "flashcard") {
    return typeof props.value === "boolean" ? !props.value : true;
  }
  if (
    kind === "slider" ||
    kind === "number" ||
    kind === "stepper" ||
    kind === "rating"
  ) {
    if (typeof props.value === "number" && Number.isFinite(props.value)) {
      return props.value;
    }
    return typeof props.min === "number" && Number.isFinite(props.min)
      ? props.min
      : 1;
  }
  if (
    kind === "select" ||
    kind === "segments" ||
    kind === "radio" ||
    kind === "radio-group" ||
    kind === "native-menu"
  ) {
    const first = Array.isArray(props.options) ? props.options[0] : undefined;
    if (first && typeof first === "object" && Object.hasOwn(first, "value")) {
      return first.value;
    }
    if (first !== undefined) return first;
    return props.value ?? "";
  }
  if (kind === "chip-input") {
    return Array.isArray(props.value) ? props.value : [];
  }
  if (kind === "color") {
    return typeof props.value === "string" && props.value
      ? props.value
      : "#7951bf";
  }
  if (typeof props.value === "string") {
    return props.value || "test";
  }
  return props.value ?? "";
}

function verifyDsl(nodes, allowedTools) {
  const ir = compileIR(nodes);
  const evaluated = evaluateTree({ nodes, state: {} });
  const defaultBlocking = [];
  const defaultWarnings = [];
  const scriptedBlocking = [];
  const scriptedWarnings = [];

  for (const diag of evaluated.diagnostics || []) {
    const entry = {
      nodeId: diag.nodeId || "",
      field: "runtime",
      stage: "defaultEval",
      message: diag.message || "运行时求值错误",
    };
    if (diag.level === "error") {
      defaultBlocking.push(entry);
    } else {
      defaultWarnings.push(entry);
    }
  }

  const allowedSet = Array.isArray(allowedTools) ? new Set(allowedTools) : null;

  function checkWritableTarget(nodeId, field, target) {
    if (typeof target !== "string" || !target) {
      scriptedBlocking.push({
        nodeId,
        field,
        stage: "scriptedChecks",
        message: `${field} 缺少有效的状态目标键。`,
      });
      return;
    }
    if (ir.computedKeys.has(target)) {
      scriptedBlocking.push({
        nodeId,
        field,
        stage: "scriptedChecks",
        message: `动作目标 ${target} 是只读派生值，不可写入。`,
      });
      return;
    }
    if (!ir.writableKeys.has(target)) {
      scriptedBlocking.push({
        nodeId,
        field,
        stage: "scriptedChecks",
        message: `动作目标 ${target} 未声明为可写状态键。`,
      });
    }
  }

  for (const node of ir.visualNodes) {
    const on = node?.props?.on;
    if (!on || typeof on !== "object") continue;
    for (const [eventName, actions] of Object.entries(on)) {
      const field = `on.${eventName}`;
      walkActions(actions, (action) => {
        if (WRITE_TARGET_OPS.has(action.op)) {
          checkWritableTarget(node.id, field, action.target);
        } else if (action.op === "reset" && Array.isArray(action.targets)) {
          for (const target of action.targets) {
            checkWritableTarget(node.id, field, target);
          }
        } else if (action.op === "callTool") {
          const toolName = action.tool;
          if (
            typeof toolName === "string" &&
            !toolName.includes("{{") &&
            allowedSet &&
            !allowedSet.has(toolName)
          ) {
            scriptedBlocking.push({
              nodeId: node.id,
              field: `${field}.callTool`,
              stage: "scriptedChecks",
              message: `未知宿主工具 ${toolName}。`,
            });
          }
          for (const targetField of [
            "resultTarget",
            "statusTarget",
            "errorTarget",
          ]) {
            if (Object.hasOwn(action, targetField)) {
              checkWritableTarget(
                node.id,
                `${field}.${targetField}`,
                action[targetField],
              );
            }
          }
        }
      });
    }
  }

  // Smoke-execute safe non-side-effect actions on default state with strict NO-OP host.
  if (defaultBlocking.length === 0 && scriptedBlocking.length === 0) {
    const visible = flattenVisible(evaluated.roots);
    let smokeCount = 0;
    const seenTemplates = new Set();
    for (const inst of visible) {
      if (smokeCount >= 24) break;
      if (inst.props?.disabled === true || inst.props?.loading === true) {
        continue;
      }
      const on = inst.props?.on;
      if (!on || typeof on !== "object") continue;
      for (const [eventName, actions] of Object.entries(on)) {
        if (smokeCount >= 24) break;
        if (hasSideEffectOp(actions)) continue;
        const dedupKey = `${inst.templateId}:${eventName}`;
        if (seenTemplates.has(dedupKey)) continue;
        seenTemplates.add(dedupKey);
        smokeCount += 1;

        const value = sampleEventValue(inst, eventName);
        const res = executeAction({
          nodes,
          state: {},
          instanceId: inst.id,
          templateId: inst.templateId,
          keyChain: inst.keyChain,
          event: eventName,
          value,
        });
        if (!res.ok) {
          if (res.error === "当前内容还不能提交，请检查已填写的字段。") {
            continue;
          }
          scriptedBlocking.push({
            nodeId: inst.templateId || inst.id,
            field: `on.${eventName}`,
            stage: "scriptedChecks",
            message: res.error || "动作冒烟执行失败",
          });
        }
      }
    }
  }

  return {
    defaultEval: defaultBlocking.length === 0 ? "pass" : "fail",
    scriptedChecks: scriptedBlocking.length === 0 ? "pass" : "fail",
    blocking: [...defaultBlocking, ...scriptedBlocking],
    warnings: [...defaultWarnings, ...scriptedWarnings],
  };
}

function parseSyntaxLocation(err) {
  const stack = typeof err?.stack === "string" ? err.stack : "";
  const lines = stack.split(/\r?\n/);
  let line = null;
  let column = null;
  if (lines.length > 0) {
    const first = lines[0];
    const match = /:(\d+)(?::(\d+))?\s*$/.exec(first);
    if (match) {
      line = Number(match[1]);
      if (match[2]) column = Number(match[2]);
    }
  }
  if (column === null && lines.length >= 3) {
    const caretIdx = lines[2].indexOf("^");
    if (caretIdx >= 0) column = caretIdx + 1;
  }
  return { line, column };
}

function verifySandboxCompile(nodes) {
  const blocking = [];
  const warnings = [];
  const sourceHashes = {};

  for (const node of nodes || []) {
    if (!node || typeof node !== "object" || node.type !== "sandbox-app") {
      continue;
    }
    const nodeId = typeof node.id === "string" ? node.id : "";
    if (nodeId) {
      sourceHashes[nodeId] = sandboxSourceHash(node);
    }
    const props =
      node.props && typeof node.props === "object" ? node.props : {};
    const js = props.js;
    if (js !== undefined && typeof js !== "string") {
      blocking.push({
        nodeId,
        field: "js",
        stage: "sandboxCompile",
        message: "sandbox-app.js 必须是字符串。",
      });
      continue;
    }
    if (typeof js === "string" && js.trim()) {
      try {
        // Compile-only syntax check. NEVER execute the compiled script!
        new vm.Script(js, { filename: `${nodeId || "sandbox"}.js` });
      } catch (err) {
        const { line, column } = parseSyntaxLocation(err);
        const loc =
          line !== null
            ? column !== null
              ? `第 ${line} 行第 ${column} 列`
              : `第 ${line} 行`
            : "未知位置";
        const entry = {
          nodeId,
          field: "js",
          stage: "sandboxCompile",
          message: `JS 语法错误 (${loc}): ${err?.message || String(err)}`,
        };
        if (line !== null) entry.line = line;
        if (column !== null) entry.column = column;
        blocking.push(entry);
      }
    }
  }

  return {
    sandboxCompile: blocking.length === 0 ? "pass" : "fail",
    sourceHashes,
    blocking,
    warnings,
  };
}

function handleRequest(req) {
  if (!req || typeof req !== "object") {
    return { ok: false, error: "invalid_request" };
  }
  const mode = req.mode || "dsl";
  const nodes = Array.isArray(req.nodes) ? req.nodes : [];
  const allowedTools = Array.isArray(req.allowedTools)
    ? req.allowedTools
    : null;

  if (mode === "dsl") {
    const dsl = verifyDsl(nodes, allowedTools);
    return { ok: true, mode, ...dsl };
  }
  if (mode === "sandbox_compile") {
    const sb = verifySandboxCompile(nodes);
    return { ok: true, mode, ...sb };
  }
  if (mode === "both") {
    const dsl = verifyDsl(nodes, allowedTools);
    const sb = verifySandboxCompile(nodes);
    return {
      ok: true,
      mode,
      defaultEval: dsl.defaultEval,
      scriptedChecks: dsl.scriptedChecks,
      sandboxCompile: sb.sandboxCompile,
      sourceHashes: sb.sourceHashes,
      blocking: [...dsl.blocking, ...sb.blocking],
      warnings: [...dsl.warnings, ...sb.warnings],
    };
  }
  return { ok: false, error: `unknown_mode:${mode}` };
}

if (process.argv.includes("--daemon")) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let response;
    try {
      const req = JSON.parse(trimmed);
      response = handleRequest(req);
    } catch (err) {
      response = { ok: false, error: err?.message || String(err) };
    }
    process.stdout.write(JSON.stringify(response) + "\n");
  });
} else {
  const raw = readFileSync(0, "utf8").trim();
  let response;
  try {
    const req = raw ? JSON.parse(raw) : {};
    response = handleRequest(req);
  } catch (err) {
    response = { ok: false, error: err?.message || String(err) };
  }
  process.stdout.write(JSON.stringify(response) + "\n");
}
