import { chartDefaults } from "./chart-bindings.js";
import { canonical } from "./variants.js";
import { SANDBOX_LITERAL_FIELDS } from "./sandbox-contract.js";
import {
  arrowScope,
  parse,
  evaluate,
  resolveTemplate,
  reserved,
  newBudget,
  charge,
  BudgetError,
} from "./expr.js";
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const initialValues = new Map([
  ...[
    "toggle",
    "checkbox",
    "flashcard",
    "popover",
    "form",
    "pressable",
    "reveal",
    "automation-goal-card",
  ].map((k) => [k, false]),
  ...[
    "carousel",
    "rating",
    "stepper",
    "swipe-stack",
    "recording-waveform",
    "legacy-map-thumbnail",
    "flight-search-submit",
  ].map((k) => [k, 0]),
  ...[
    "input",
    "textarea",
    "date",
    "learning-course-reminder-time-picker",
    "flight-airport-picker",
    "flight-airport-autocomplete",
    "flight-native-airport-picker",
  ].map((k) => [k, ""]),
  ["chip-input", []],
  ["color", "#7951bf"],
  ["quiz", -1],
  ["flight-passenger-popover", 1],
]);
const optionInputs = new Set([
  "select",
  "segments",
  "radio",
  "radio-group",
  "native-menu",
  "flight-search-preference",
  "flight-results-filter-control",
]);
function defaultsFor(nodes, declared, version = 1) {
  const defaults = Object.assign(Object.create(null), declared);
  const children = new Map();
  for (const n of nodes) {
    if (!children.has(n.parent)) children.set(n.parent, []);
    children.get(n.parent).push(n);
  }
  for (const n of nodes) {
    const p = n.props || {},
      kind = canonical(n.type),
      isActivity = kind === "countdown" || (kind === "list" && p.editable === true),
      key = isActivity ? p.bind || n.id : version === 2 ? p.bind : p.bind || n.id;
    if (kind === "chart" && p.layout === "explorer") {
      for (const [name, value] of Object.entries(
        chartDefaults(n.id, p, children.get(n.id)),
      ))
        if (!Object.hasOwn(declared, name)) defaults[name] = value;
      continue;
    }
    if (kind === "flight-calendar-modal") {
      for (const name of [
        p.departBind || "departDate",
        p.returnBind || "returnDate",
      ])
        if (!reserved.has(name)) defaults[name] ??= "";
    }
    if (kind === "plot-surface") {
      for (const axis of [p.xBind, p.yBind])
        if (validName(axis) && !Object.hasOwn(defaults, axis)) defaults[axis] = 50;
      if (validName(p.bind) && !Object.hasOwn(defaults, p.bind)) defaults[p.bind] = { x: 50, y: 50 };
    }
    if (kind === "sandbox-app") {
      if (
        validName(p.bind) &&
        !Object.hasOwn(defaults, p.bind) &&
        Object.hasOwn(p, "initialState")
      ) {
        defaults[p.bind] = p.initialState;
      }
      continue;
    }
    if (!key || reserved.has(key)) continue;
    if (Object.hasOwn(declared, key)) {
      if (Object.hasOwn(p, "default")) defaults[key] = p.default;
      continue;
    }
    if (kind === "list" && p.editable === true) {
      const items = Array.isArray(p.items) ? p.items : [];
      const rows = items
        .slice(0, 64)
        .map((item, i) => ({
          id: "initial-" + i,
          text: Array.from(String(item?.text ?? item ?? "").trim())
            .slice(0, 160)
            .join(""),
          done: item?.done === true,
        }))
        .filter((row) => row.text);
      defaults[key] = { rows, filter: "all" };
      continue;
    }
    if (kind === "countdown") {
      defaults[key] = {
        remainingMs: Math.round(
          clamp(Number(p.seconds) || 60, 1, 86400) * 1000,
        ),
      };
      continue;
    }
    if (Object.hasOwn(p, "default")) {
      defaults[key] = p.default;
      continue;
    }
    if (Object.hasOwn(defaults, key)) continue;
    const first = children.get(n.id)?.[0];
    if (initialValues.has(kind)) defaults[key] = initialValues.get(kind);
    else if (optionInputs.has(kind)) {
      const opt = p.options?.[0];
      defaults[key] =
        opt?.value ?? opt ?? first?.props?.value ?? first?.id ?? "";
    } else if (kind === "tabs") defaults[key] = first?.id ?? "";
    else if (kind === "details") defaults[key] = !!p.open;
    else if (kind === "slider" || kind === "number") defaults[key] = p.min ?? 0;
    else if (kind === "page-editable-image") defaults[key] = p.alt || "";
    else if (
      p.bind &&
      (p.action === "set" ||
        kind === "flight-selection-region" ||
        kind === "flight-booking-continue")
    )
      defaults[key] = "";
  }
  return defaults;
}
function plot(p, env, warnings, ctx) {
  const x0 = Number.isFinite(+p.xMin) ? +p.xMin : 0;
  const x1 = Number.isFinite(+p.xMax) && +p.xMax > x0 ? +p.xMax : x0 + 1;
  const series = (Array.isArray(p.series) ? p.series : []).slice(0, 5);
  const plotEnv = Object.assign(Object.create(null), env);
  const computed = series.map((s, index) => {
    if (!s || typeof s !== "object") return { label: "", points: [] };
    let ast;
    try {
      ast = parse(String(s.expr ?? "0"));
    } catch {
      warnings.add("曲线公式无效");
    }
    const points = [];
    if (ast) {
      for (let i = 0; i <= 220; i++) {
        const x = x0 + ((x1 - x0) * i) / 220;
        plotEnv.x = x;
        let y = null;
        try {
          const v = evaluate(ast, plotEnv, ctx);
          if (typeof v === "number" && Number.isFinite(v)) y = v;
        } catch (err) {
          if (err instanceof BudgetError) throw err;
          if (warnings.size < 8) warnings.add(err.message);
        }
        points.push([x, y]);
      }
    }
    return { label: s.label || "曲线 " + (index + 1), color: s.color, points };
  });
  const ys = computed.flatMap((s) =>
    s.points.map((a) => a[1]).filter((n) => n !== null),
  );
  let y0 = Number.isFinite(+p.yMin) ? +p.yMin : Math.min(0, ...ys);
  let y1 = Number.isFinite(+p.yMax) ? +p.yMax : Math.max(1, ...ys);
  if (y1 <= y0) y1 = y0 + 1;
  return { ...p, xMin: x0, xMax: x1, yMin: y0, yMax: y1, series: computed };
}

export function encodeInstanceId(templateId, keyChain = []) {
  return keyChain.length
    ? templateId +
        "::" +
        keyChain.map((k) => encodeURIComponent(String(k))).join("/")
    : templateId;
}

const metadata = new Set(["protocol", "state", "computed", "lifecycle"]);
export const AUTOMATIC_FORBIDDEN_HOST_OPS = Object.freeze(new Set(["send", "openUrl", "copy"]));
const protectedNames = new Set([
  ...reserved,
  "pi",
  "PI",
  "e",
  "$value",
  "$index",
]);
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const validName = (name) =>
  typeof name === "string" && KEY_RE.test(name) && !protectedNames.has(name);
const diagnostic = (message, level = "error", nodeId) => ({
  level,
  message,
  ...(nodeId && { nodeId }),
});

export function compileIR(nodes = []) {
  const version = nodes.some(
    (n) =>
      ["state", "computed", "group", "each", "sandbox-app", "lifecycle"].includes(n.type) ||
      (n.type === "protocol" && n.props?.version === 2) ||
      Object.hasOwn(n, "when") ||
      Object.hasOwn(n.props || {}, "when") ||
      Object.hasOwn(n.props || {}, "on"),
  )
    ? 2
    : 1;
  const ir = {
    version,
    stateDecls: Object.create(null),
    writableKeys: new Set(),
    activityKeys: new Map(),
    persistableKeys: new Set(),
    computedKeys: new Set(),
    computedDecls: [],
    visualNodes: [],
    childrenOf: new Map(),
    parentOf: new Map(),
    templateById: new Map(),
    childrenByParent: new Map(),
    diagnostics: [],
  };
  const pending = [];
  let visual = false;
  for (const n of nodes) {
    const p = n.props || {},
      parent = n.parent || "root";
    if (metadata.has(n.type)) {
      if (visual || parent !== "root") {
        ir.diagnostics.push(
          diagnostic("声明必须位于视觉节点之前且位于根级", "error", n.id),
        );
        continue;
      }
      if (n.type === "lifecycle") {
        if (ir.lifecycle) ir.diagnostics.push(diagnostic("重复的 lifecycle 声明", "error", n.id));
        else {
          const list = v => v == null ? [] : Array.isArray(v) ? v : [v];
          ir.lifecycle = { onMount: list(p.onMount), watches: list(p.watches), timers: list(p.timers) };
        }
      } else if (n.type === "state") {
        for (const [key, v] of Object.entries(
          p.values ?? (p.name ? { [p.name]: p.initial } : {}),
        )) {
          if (!validName(key))
            ir.diagnostics.push(diagnostic("无效的状态名 " + key));
          else {
            ir.stateDecls[key] = v;
            ir.writableKeys.add(key);
          }
        }
      } else if (n.type === "computed")
        pending.push(
          ...(p.items ??
            Object.entries(p.values || {}).map(([name, expr]) => ({
              name,
              expr,
            }))),
        );
      continue;
    }
    visual = true;
    if (
      (version === 2 && ir.templateById.has(n.id)) ||
      (parent !== "root" && !ir.templateById.has(parent))
    ) {
      ir.diagnostics.push(
        diagnostic("节点重复或缺少视觉父节点", "error", n.id),
      );
      continue;
    }
    // Legacy catalogues can reuse an ID. Attach to the actual parent record
    // visible at this point in the stream, as the original Worker did.
    const owner = parent === "root" ? null : ir.templateById.get(parent);
    ir.parentOf.set(n, owner);
    if (!ir.childrenOf.has(owner)) ir.childrenOf.set(owner, []);
    ir.childrenOf.get(owner).push(n);
    ir.visualNodes.push(n);
    ir.templateById.set(n.id, n);
    if (!ir.childrenByParent.has(parent)) ir.childrenByParent.set(parent, []);
    ir.childrenByParent.get(parent).push(n);
    const kind = canonical(n.type);
    const isActivity = kind === "countdown" || (kind === "list" && p.editable === true);
    if (isActivity) {
      const aKey = typeof p.bind === "string" && p.bind ? p.bind : n.id;
      if (validName(aKey)) ir.activityKeys.set(aKey, kind);
    } else {
      if (validName(p.bind)) ir.writableKeys.add(p.bind);
      if (kind === "plot-surface") {
        const pointKey =
          typeof p.bind === "string" ? p.bind : version === 2 ? null : n.id;
        if (validName(pointKey)) ir.writableKeys.add(pointKey);
        for (const axis of [p.xBind, p.yBind])
          if (validName(axis)) ir.writableKeys.add(axis);
      }
    }
  }
  for (const key of ir.activityKeys.keys()) ir.writableKeys.delete(key);
  for (const d of pending) {
    if (
      !validName(d?.name) ||
      ir.writableKeys.has(d.name) ||
      ir.activityKeys.has(d.name) ||
      ir.computedKeys.has(d.name)
    )
      ir.diagnostics.push(diagnostic("派生名无效或重复 " + d?.name));
    else {
      ir.computedKeys.add(d.name);
      ir.computedDecls.push(d);
    }
  }
  for (const key of ir.writableKeys)
    if (!ir.computedKeys.has(key)) ir.persistableKeys.add(key);
  for (const key of ir.activityKeys.keys())
    if (!ir.computedKeys.has(key)) ir.persistableKeys.add(key);
  return ir;
}

export function computeEnv(ir, state = {}, extra = {}, budget = newBudget()) {
  const defaults = defaultsFor(ir.visualNodes, ir.stateDecls, ir.version);
  const values = { ...defaults, ...state },
    computed = Object.create(null);
  const env = {
    t: 0,
    ...extra,
    ...values,
    pi: Math.PI,
    PI: Math.PI,
    e: Math.E,
  };
  const diagnostics = [...ir.diagnostics];
  for (const { name, expr } of ir.computedDecls) {
    try {
      computed[name] =
        typeof expr === "string" && !expr.includes("{{")
          ? evaluate(parse(expr), env, { budget })
          : resolveTemplate(expr, env, { budget });
    } catch (err) {
      if (err instanceof BudgetError) throw err;
      diagnostics.push(diagnostic(err.message, "error", name));
      computed[name] = null;
    }
    env[name] = computed[name];
  }
  return { defaults, values, computed, env, diagnostics };
}
function visible(n, scope, ctx) {
  const when = Object.hasOwn(n, "when") ? n.when : n.props?.when;
  return (
    (when === undefined || !!resolveTemplate(when, scope, ctx)) &&
    resolveTemplate(n.props?.visible, scope, ctx) !== false
  );
}

function iterations(n, scope, ctx) {
  const p = n.props,
    rows = resolveTemplate(p.in, scope, ctx);
  if (!Array.isArray(rows)) {
    ctx.report("循环需要数组", "error", n.id);
    return [];
  }
  if (rows.length > 100) ctx.report("循环最多显示 100 项", "warning", n.id);
  return rows.slice(0, 100).map((item, i) => {
    charge(ctx.budget);
    const locals = { [p.as]: item, [p.index || "$index"]: i };
    const key = resolveTemplate(p.key, { ...scope, ...locals }, ctx);
    return { locals, key: String(key ?? "") };
  });
}

function interactive(ir, n) {
  const p = n.props || {},
    type = canonical(n.type);
  return !!(
    p.on ||
    p.bind ||
    p.action ||
    (type === "plot-surface" && (p.xBind || p.yBind)) ||
    initialValues.has(type) ||
    optionInputs.has(type) ||
    [
      "button",
      "slider",
      "number",
      "tabs",
      "details",
      "chart",
      "countdown",
      "flight-calendar-modal",
    ].includes(type) ||
    p.editable ||
    (ir.childrenOf.get(n) || []).some((child) => interactive(ir, child))
  );
}

export function evaluateTree({
  nodes = [],
  state = {},
  time = 0,
  playing = null,
  revision = 0,
  settled = true,
} = {}) {
  const ir = compileIR(nodes),
    budget = newBudget(),
    warnings = new Set();
  const result = {
    version: ir.version,
    revision,
    settled,
    roots: [],
    defaults: {},
    writableKeys: [...ir.writableKeys],
    activityKeys: Object.fromEntries(ir.activityKeys),
    persistableKeys: [...ir.persistableKeys],
    computed: {},
    diagnostics: [],
    warnings: [],
  };
  const report = (msg, level = "error", id) =>
    result.diagnostics.push(diagnostic(msg, level, id));
  const ctx = { budget, report, warn: (msg) => warnings.add(msg) };
  let visited = 0;
  function expand(parent, scope, chain, destination) {
    for (const n of ir.childrenOf.get(parent) || []) {
      if (++visited > 600) throw new BudgetError("展开节点超过 600");
      if (!visible(n, scope, ctx)) continue;
      if (n.type === "group") {
        expand(n, scope, chain, destination);
        continue;
      }
      if (n.type === "each") {
        const rows = iterations(n, scope, ctx),
          used = new Set(),
          keys = new Set(rows.map((r) => r.key));
        const writable = interactive(ir, n);
        for (const [i, row] of rows.entries()) {
          let key = row.key;
          if (!key.trim() || used.has(key)) {
            report("循环键为空或重复", writable ? "error" : "warning", n.id);
            if (writable) continue;
            key = "__idx_" + i;
            while (keys.has(key) || used.has(key)) key += "_";
          }
          used.add(key);
          expand(n, { ...scope, ...row.locals }, [...chain, key], destination);
        }
        continue;
      }
      const { on, when, ...rawRender } = n.props || {};
      let props;
      if (n.type === "sandbox-app") {
        const metaRender = {};
        const literalFields = {};
        for (const [k, v] of Object.entries(rawRender)) {
          if (SANDBOX_LITERAL_FIELDS.includes(k)) literalFields[k] = v;
          else metaRender[k] = v;
        }
        props = { ...resolveTemplate(metaRender, scope, ctx), ...literalFields };
      } else {
        const render =
          n.type === "svg" || canonical(n.type) === "vector"
            ? Object.fromEntries(
                Object.entries(rawRender).map(([k, v]) => [
                  k,
                  typeof v === "string" &&
                  (k === "markup" || k === "svg" || k === "code" || k === "children")
                    ? v.replace(/\{\{([^{}]+)\}\}/g, (_, expr) =>
                        "{{" +
                        expr
                          .replace(/&lt;/g, "<")
                          .replace(/&gt;/g, ">")
                          .replace(/&amp;/g, "&")
                          .replace(/&apos;/g, "'")
                          .replace(/&quot;/g, '"') +
                        "}}",
                      )
                    : v,
                ]),
              )
            : rawRender;
        props = resolveTemplate(render, scope, ctx);
      }
      const id = encodeInstanceId(n.id, chain);
      if (n.type === "plot")
        props = plot(
          props,
          { ...scope, t: id === playing ? time : 0 },
          warnings,
          ctx,
        );
      if (on !== undefined) props.on = on;
      const item = {
        id,
        templateId: n.id,
        keyChain: chain,
        type: n.type,
        props,
        children: [],
      };
      destination.push(item);
      expand(n, scope, chain, item.children);
    }
  }
  try {
    const base = computeEnv(ir, state, { t: time }, budget);
    Object.assign(result, {
      defaults: base.defaults,
      computed: base.computed,
      diagnostics: base.diagnostics,
    });
    expand(null, base.env, [], result.roots);
  } catch (err) {
    report(err.message);
  }
  for (const msg of warnings) report(msg, "warning");
  result.warnings = [
    ...new Set(result.diagnostics.map((d) => d.message)),
  ].slice(0, 8);
  return result;
}

function locate(ir, base, id, chain, ctx) {
  const [template, encoded, ...invalid] = id.split("::");
  if (invalid.length) throw Error("实例 ID 无效");
  if (encoded !== undefined) {
    const decoded = encoded.split("/").map(decodeURIComponent);
    if (chain.length && encodeInstanceId(template, chain) !== id)
      throw Error("实例键不匹配");
    chain = decoded;
  }
  const target = ir.templateById.get(template);
  if (!target) throw Error("找不到目标组件");
  const ancestors = [];
  for (let n = target; n; n = ir.parentOf.get(n)) ancestors.push(n);
  let locals = {},
    scope = base,
    depth = 0;
  for (const n of ancestors.reverse()) {
    if (!visible(n, scope, ctx)) throw Error("目标组件已隐藏");
    if (n.type !== "each") continue;
    const key = chain[depth++];
    const matches = iterations(n, scope, ctx).filter(
      (row) => row.key.trim() && row.key === String(key),
    );
    if (key == null || matches.length !== 1)
      throw Error("循环实例已删除或键不唯一");
    locals = { ...locals, ...matches[0].locals };
    scope = { ...base, ...locals };
  }
  if (depth !== chain.length) throw Error("实例路径无效");
  for (const k of ["disabled", "loading"])
    if (resolveTemplate(target.props?.[k], scope, ctx))
      throw Error("当前内容还不能提交，请检查已填写的字段。");
  return { target, locals, scope, chain, ancestors };
}
const strictContext = (budget) => ({
  budget,
  report: (msg, level = "error") => {
    if (level !== "warning") throw Error(msg);
  },
});

function utf8ByteLength(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

export function codePointLength(str) {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

export function assertProtocolJson(value, depth = 0, seen = new Set()) {
  if (depth > 6) throw Error("状态嵌套层级超过限制");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw Error("状态值必须是有限数字");
    return;
  }
  if (typeof value === "string") {
    if (codePointLength(value) > 4000) throw Error("状态字符串超过长度限制");
    return;
  }
  if (typeof value !== "object")
    throw Error("状态值无法无损序列化为 JSON");
  if (seen.has(value)) throw Error("状态值不能包含循环引用");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > 200) throw Error("状态数组最多 200 项");
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) throw Error("状态数组不能包含空位");
        assertProtocolJson(value[i], depth + 1, seen);
      }
      return;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      throw Error("状态值必须是普通 JSON 对象");
    const keys = Object.keys(value);
    if (keys.length > 64) throw Error("状态对象键数超过限制");
    for (const k of keys) {
      if (reserved.has(k) || codePointLength(k) > 128)
        throw Error("状态对象包含非法键名 " + k);
      assertProtocolJson(value[k], depth + 1, seen);
    }
  } finally {
    seen.delete(value);
  }
}

function findImplicitSubmitter(ir, formNode) {
  const found = [];
  function walk(node) {
    for (const child of ir.childrenOf.get(node) || []) {
      if (child.type === "form") continue;
      if (canonical(child.type) === "button" && child.props?.submit === true)
        found.push(child);
      walk(child);
    }
  }
  walk(formNode);
  return found.length === 1 ? found[0] : null;
}

export function resolveTurnSubmission({
  nodes = [],
  state = {},
  sourceId = "",
  submitterId = "",
  keyChain = [],
  time = 0,
} = {}) {
  try {
    const ir = compileIR(nodes),
      ctx = strictContext(newBudget());
    const { env } = computeEnv(ir, state, { t: time }, ctx.budget);
    const source = locate(ir, env, sourceId, keyChain, ctx);
    if (submitterId) {
      const submit = locate(ir, env, submitterId, source.chain, ctx);
      if (!submit.ancestors.includes(source.target))
        throw Error("提交按钮不属于该表单");
    }
    const { type, props } = source.target;
    if (
      !["button", "form"].includes(type) ||
      props?.action !== "send" ||
      typeof props.message !== "string"
    )
      throw Error("这个控件没有设置发送动作。");
    const value = resolveTemplate(props.message, source.scope, ctx);
    if (
      !["string", "number", "boolean"].includes(typeof value) ||
      !String(value).trim()
    )
      throw Error("发送内容为空，请填写后重试。");
    return { text: String(value) };
  } catch (err) {
    return { error: err.message };
  }
}
export function executeAction(options) {
  return executeActions(options);
}

export function executeLifecycleActions({ nodes, state, actions, extra = {}, time = 0 }) {
  return executeActions({ nodes, state, time }, { actions, extra });
}

function executeActions({
  nodes = [],
  state = {},
  instanceId = "",
  templateId = "",
  submitterId = "",
  keyChain = [],
  event = "click",
  value,
  time = 0,
} = {}, automatic) {
  let diagnostics = [];
  try {
    const ir = compileIR(nodes),
      budget = newBudget(),
      ctx = strictContext(budget);
    let base = computeEnv(ir, state, { t: time }, budget);
    diagnostics = base.diagnostics;
    if (diagnostics.some((d) => d.level === "error"))
      throw Error("声明或派生表达式无效");
    if (instanceId && templateId && instanceId.split("::")[0] !== templateId)
      throw Error("实例模板不匹配");
    const located = automatic ? { target: { id: "lifecycle", type: "lifecycle" }, ancestors: [], chain: [], locals: {} } : locate(
      ir,
      base.env,
      instanceId || templateId,
      keyChain,
      ctx,
    );
    const { target, ancestors, chain: targetChain } = located;
    if (event === "submit" && canonical(target.type) === "form") {
      const effectiveSubmitter =
        submitterId ||
        (() => {
          const btn = findImplicitSubmitter(ir, target);
          return btn ? encodeInstanceId(btn.id, targetChain) : "";
        })();
      if (effectiveSubmitter) {
        const submit = locate(ir, base.env, effectiveSubmitter, targetChain, ctx);
        if (!submit.ancestors.includes(target))
          throw Error("提交按钮不属于该表单");
      }
    }
    const events = target.props?.on;
    if (!automatic && (!events || !Object.hasOwn(events, event)))
      throw Error("未定义事件 " + event);
    const patch = {},
      hostOps = [];
    const draft = { ...state };
    let dirty = false,
      steps = 0,
      sent = false;
    const eachAncestors = ancestors.filter((n) => n.type === "each");
    let liveLocals = { ...located.locals };
    let deletedLocalKeys = new Set();

    function refreshEnv() {
      if (!dirty) return;
      base = computeEnv(ir, draft, { t: time }, budget);
      if (base.diagnostics.some((d) => d.level === "error"))
        throw Error("派生表达式无效");
      deletedLocalKeys = new Set();
      if (eachAncestors.length) {
        let nextLocals = {},
          loopScope = base.env,
          depth = 0;
        for (const eachNode of eachAncestors) {
          const p = eachNode.props || {};
          const key = targetChain[depth++];
          const indexName = p.index || "$index";
          const matches = iterations(eachNode, loopScope, ctx).filter(
            (row) => row.key.trim() && row.key === String(key),
          );
          if (matches.length === 1) {
            nextLocals = { ...nextLocals, ...matches[0].locals };
            loopScope = { ...base.env, ...nextLocals };
            continue;
          }
          const sourceRows =
            typeof p.source === "string"
              ? Object.hasOwn(draft, p.source)
                ? draft[p.source]
                : base.defaults[p.source]
              : null;
          if (Array.isArray(sourceRows)) {
            const foundIdx = sourceRows.findIndex(
              (item) => item != null && String(item.id ?? "") === String(key),
            );
            const foundCount = sourceRows.filter(
              (item) => item != null && String(item.id ?? "") === String(key),
            ).length;
            if (foundIdx >= 0 && foundCount === 1) {
              nextLocals = {
                ...nextLocals,
                [p.as]: sourceRows[foundIdx],
                [indexName]: foundIdx,
              };
              loopScope = { ...base.env, ...nextLocals };
              continue;
            }
          }
          deletedLocalKeys.add(p.as);
          deletedLocalKeys.add(indexName);
        }
        liveLocals = nextLocals;
      }
      dirty = false;
    }

    const scope = { ...base.env, $value: value };
    if (automatic) {
      for (const key of ["$dt", "$timerId", "$watchKey", "$prev", "$next"]) {
        if (!Object.hasOwn(automatic.extra, key)) continue;
        const v = automatic.extra[key];
        assertProtocolJson(v);
        scope[key] = key === "$dt" ? clamp(Number(v) || 0, 0, 0.25) : v;
      }
    }
    for (const key of ir.computedKeys) {
      if (Object.hasOwn(located.locals, key)) continue;
      Object.defineProperty(scope, key, {
        enumerable: true,
        configurable: true,
        get() {
          refreshEnv();
          return base.computed[key];
        },
      });
    }
    for (const localKey of Object.keys(located.locals)) {
      Object.defineProperty(scope, localKey, {
        enumerable: true,
        configurable: true,
        get() {
          refreshEnv();
          if (deletedLocalKeys.has(localKey))
            throw Error("当前循环项已被移除，后续步骤无法再引用");
          return liveLocals[localKey];
        },
      });
    }
    const read = (v) => resolveTemplate(v, scope, { budget, phase: "event" });
    function assertWritable(key) {
      if (
        !validName(key) ||
        ir.computedKeys.has(key) ||
        ((automatic || ir.version === 2) && !ir.writableKeys.has(key))
      )
        throw Error("不可写的状态键 " + key);
    }
    function write(key, v) {
      assertWritable(key);
      assertProtocolJson(v);
      patch[key] = draft[key] = v;
      if (!Object.hasOwn(located.locals, key)) scope[key] = v;
      dirty = true;
    }
    function run(actions, depth = 0) {
      for (const a of Array.isArray(actions) ? actions : [actions]) {
        charge(budget);
        if (++steps > 64 || depth > 6)
          throw new BudgetError("动作超过步数或层级限制");
        if (sent) throw Error("发送必须是最后一个动作");
        const key = a.target;
        if (automatic && AUTOMATIC_FORBIDDEN_HOST_OPS.has(a.op))
          throw Error("自动事件禁止执行 " + a.op);
        switch (a.op) {
          case "if": {
            const branch = read(a.test) ? a.then : a.else;
            if (branch !== undefined) run(branch, depth + 1);
            break;
          }
          case "set":
            write(key, read(a.value));
            break;
          case "toggle":
            write(
              key,
              !(Object.hasOwn(draft, key) ? draft[key] : base.defaults[key]),
            );
            break;
          case "reset": {
            const keys = a.targets ?? Object.keys(ir.stateDecls);
            if (!Array.isArray(keys)) throw Error("重置目标需要数组");
            for (const k of keys) write(k, base.defaults[k]);
            break;
          }
          case "push":
          case "remove":
          case "update": {
            const rows = Object.hasOwn(draft, key)
              ? draft[key]
              : base.defaults[key];
            if (!Array.isArray(rows)) throw Error("动作目标需要数组");
            if (a.op === "push") {
              if (rows.length >= 200) throw Error("数组最多 200 项");
              const item = read(a.item);
              write(key, read(a.prepend) ? [item, ...rows] : [...rows, item]);
              break;
            }
            if (!Object.hasOwn(a, "byId")) {
              if (typeof a.where !== "string") throw Error("动作需要 byId 或 where");
              const arrow = parse(a.where);
              if (arrow.type !== "ArrowFunctionExpression") throw Error("where 需要箭头函数");
              const eventCtx = { budget, phase: "event" };
              const result = [];
              for (const [i, row] of rows.entries()) {
                const local = arrowScope(arrow, scope, row, i);
                if (!evaluate(arrow.body, local, eventCtx)) result.push(row);
                else if (a.op === "update") {
                  const fields = resolveTemplate(a.patch, local, eventCtx);
                  assertProtocolJson(fields);
                  if (!fields || typeof fields !== "object" || Array.isArray(fields))
                    throw Error("更新字段需要对象");
                  result.push({ ...row, ...fields });
                }
              }
              write(key, result);
              break;
            }
            const id = read(a.byId);
            const matches = rows.filter((r) => r?.id === id);
            if (id == null || matches.length !== 1)
              throw Error("找不到唯一的目标记录");
            if (a.op === "remove")
              write(
                key,
                rows.filter((r) => r !== matches[0]),
              );
            else {
              const fields = read(a.patch);
              if (
                !fields ||
                typeof fields !== "object" ||
                Array.isArray(fields)
              )
                throw Error("更新字段需要对象");
              write(
                key,
                rows.map((r) => (r === matches[0] ? { ...r, ...fields } : r)),
              );
            }
            break;
          }
          case "callTool": {
            const tool = read(a.tool);
            if (typeof tool !== "string" || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(tool) || reserved.has(tool))
              throw Error("工具名无效");
            const args = Object.hasOwn(a, "args") ? read(a.args) : {};
            assertProtocolJson(args);
            if (!args || typeof args !== "object" || Array.isArray(args))
              throw Error("工具参数需要对象");
            const slotId = Object.hasOwn(a, "slotId") ? read(a.slotId) : target.id + ":" + tool;
            if (typeof slotId !== "string" || !slotId.trim()) throw Error("工具槽位无效");
            const confirmed = Object.hasOwn(a, "confirmed") ? a.confirmed : false;
            if (typeof confirmed !== "boolean") throw Error("确认标记需要布尔值");
            const op = { op: a.op, tool, args, slotId, confirmed };
            for (const field of ["resultTarget", "statusTarget", "errorTarget"]) {
              if (!Object.hasOwn(a, field)) continue;
              const name = a[field];
              assertWritable(name);
              if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name)) throw Error("状态键名无效");
              op[field] = name;
            }
            hostOps.push(op);
            break;
          }
          case "openEntityDetail": {
            const refId = read(a.refId);
            if (typeof refId !== "string" || !refId.trim()) throw Error("实体引用无效");
            hostOps.push({ op: a.op, refId });
            break;
          }
          case "openUrl": {
            const url = read(a.url);
            if (
              typeof url !== "string" ||
              !/^https?:\/\//i.test(url) ||
              !["http:", "https:"].includes(new URL(url).protocol)
            )
              throw Error("链接必须是 HTTP(S) 地址");
            hostOps.push({ op: a.op, url });
            break;
          }
          case "copy":
          case "toast":
          case "send": {
            const field = a.op === "send" ? "message" : "text";
            const text = read(a[field]);
            if (
              !["string", "boolean", "number"].includes(typeof text) ||
              (a.op === "send" && !String(text).trim())
            )
              throw Error("动作缺少文本");
            const op = { op: a.op, [field]: String(text) };
            if (a.op === "copy" && a.notice !== undefined)
              op.notice = read(a.notice);
            hostOps.push(op);
            sent = a.op === "send";
            break;
          }
          default:
            throw Error("未知动作 " + a.op);
        }
      }
    }
    if (canonical(target.type) === "plot-surface" && event === "change") {
      if (![value?.x, value?.y].every(v => Number.isFinite(v) && v >= 0 && v <= 100))
        throw Error("选点坐标需要 0 到 100 的百分比");
      const p = target.props;
      if (p.bind) write(p.bind, value);
      if (p.xBind) write(p.xBind, value.x);
      if (p.yBind) write(p.yBind, value.y);
    }
    run(automatic ? automatic.actions : events[event]);
    for (const v of Object.values(patch)) assertProtocolJson(v);
    const mergedState = { ...state, ...patch };
    if (
      utf8ByteLength(JSON.stringify({ changes: patch, revision: 1 })) > 128256 ||
      utf8ByteLength(JSON.stringify(mergedState)) > 128000
    )
      throw Error("状态补丁超过大小限制");
    return { ok: true, patch, nextState: draft, hostOps, diagnostics };
  } catch (err) {
    return {
      ok: false,
      patch: null,
      nextState: state,
      hostOps: [],
      error: err.message,
      diagnostics: [...diagnostics, diagnostic(err.message)],
    };
  }
}
