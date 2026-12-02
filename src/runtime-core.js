/**
 * Pure Runtime Interface Contract (Frozen Step-0 Stub).
 *
 * Track B (`astra-runtime`) owns the full implementation of this file and `src/expr.js`.
 * Track C (`astra-browser`) imports ONLY these exported symbols and MUST NOT edit this file.
 */

export function encodeInstanceId(templateId, keyChain = []) {
  if (!keyChain.length) return templateId;
  return (
    templateId +
    "::" +
    keyChain.map((k) => encodeURIComponent(String(k))).join("/")
  );
}

export function compileIR(nodes = []) {
  return {
    version: 1,
    stateDecls: Object.create(null),
    writableKeys: new Set(),
    computedDecls: [],
    computedKeys: new Set(),
    templateById: new Map(nodes.map((n) => [n.id, n])),
    childrenByParent: new Map(),
    diagnostics: [],
  };
}

export function computeEnv(ir, state = {}, extra = {}) {
  const defaults = { ...(ir?.stateDecls || {}) };
  const values = { ...defaults, ...state };
  const computed = Object.create(null);
  const env = Object.assign(Object.create(null), values, {
    pi: Math.PI,
    PI: Math.PI,
    e: Math.E,
    t: 0,
    ...extra,
  });
  return { defaults, values, computed, env, diagnostics: [] };
}

export function evaluateTree({
  nodes = [],
  state = {},
  time = 0,
  playing = null,
  revision = 0,
  settled = true,
} = {}) {
  return {
    version: 1,
    revision,
    settled,
    roots: [],
    defaults: {},
    computed: {},
    warnings: [],
    diagnostics: [],
  };
}

export function executeAction({
  nodes = [],
  state = {},
  instanceId = "",
  templateId = "",
  keyChain = [],
  event = "click",
  value,
  time = 0,
} = {}) {
  return {
    ok: false,
    patch: null,
    nextState: state,
    hostOps: [],
    error: "Runtime core not yet implemented.",
    diagnostics: [],
  };
}

export function resolveTurnSubmission({
  nodes = [],
  state = {},
  sourceId = "",
  submitterId = "",
  keyChain = [],
  time = 0,
} = {}) {
  return { error: "Runtime core not yet implemented." };
}
