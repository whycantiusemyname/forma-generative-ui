import { AUTOMATIC_FORBIDDEN_HOST_OPS, compileIR, computeEnv, executeLifecycleActions } from "./runtime-core.js";
import { newBudget, resolveTemplate } from "./expr.js";

export const mergeState = (persistedState, ephemeralState) => ({ ...persistedState, ...ephemeralState });
const clamp = (value, min, max, fallback) =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : fallback));
const settled = status => status === "done" || status === "example";
const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function createLifecycleScheduler(options = {}) {
  const {
    now = () => performance.now(), setTimeout: later = globalThis.setTimeout,
    clearTimeout: cancel = globalThis.clearTimeout, setInterval: repeat = globalThis.setInterval,
    clearInterval: stop = globalThis.clearInterval, isDocumentHidden = () => !!globalThis.document?.hidden,
    onPersist = () => {}, onChange = () => {}, onDiagnostic = () => {}, onHostOps = () => {},
  } = options;
  let nodes, ir, id, revision, status, active = false;
  let mountGeneration = 0, editVersion = 0;
  let persisted = {}, ephemeral = {};
  const owners = new Map(), timers = new Map(), watches = new Map();
  const getEffectiveState = () => mergeState(persisted, ephemeral);
  const isStale = gen => gen !== mountGeneration;
  function scope() {
    if (!active || !ir?.lifecycle) return {};
    try { return computeEnv(ir, getEffectiveState()).env; }
    catch (error) { onDiagnostic(error.message); return {}; }
  }

  function reset() {
    mountGeneration++;
    active = false;
    for (const timer of timers.values()) stop(timer.handle);
    for (const watch of watches.values()) cancel(watch.handle);
    timers.clear();
    watches.clear();
    owners.clear();
    ephemeral = {};
  }

  function commit(patch, timer, depth) {
    if (!Object.keys(patch).length) return;
    const before = scope();
    if (timer && timer.persist !== "always") {
      Object.assign(ephemeral, patch);
      for (const key of Object.keys(patch)) owners.set(key, timer.id);
    } else {
      persisted = { ...persisted, ...patch };
      for (const key of Object.keys(patch)) {
        delete ephemeral[key];
        owners.delete(key);
      }
      onPersist(patch);
    }
    onChange();
    reconcile(before, depth);
  }

  function run(actions, extra, timer, depth) {
    const res = executeLifecycleActions({ nodes, state: getEffectiveState(), actions, extra });
    if (!res.ok) { onDiagnostic(res.error); return; }
    const forbidden = res.hostOps.find(op => AUTOMATIC_FORBIDDEN_HOST_OPS.has(op.op));
    if (forbidden) { onDiagnostic("自动事件禁止执行 " + forbidden.op); return; }
    const gen = mountGeneration, edit = editVersion;
    const stale = () => isStale(gen) || edit !== editVersion || (timer && !timers.get(timer.id)?.enabled);
    commit(res.patch, timer, depth);
    if (res.hostOps.length && !stale()) {
      // Loading can publish synchronously. A completion after await starts a
      // new cascade, but still consumes the same watch's sliding-window quota.
      let callbackDepth = depth;
      onHostOps(res.hostOps, {
        isStale: stale,
        commitState: patch => { if (!stale()) commit(patch, timer, callbackDepth); },
      });
      callbackDepth = 0;
    }
  }

  function trigger(rule, index, extra, depth) {
    const watch = watches.get(index) ?? { times: [] };
    watches.set(index, watch);
    if (watch.tripped) return;
    const delay = clamp(rule.debounceMs, 0, 5000, 0);
    const gen = mountGeneration;
    function fire() {
      if (isStale(gen) || watch.tripped) return;
      if (!delay && depth >= 3) { onDiagnostic("watch 同步级联超过 3 层"); return; }
      const time = now();
      watch.times = watch.times.filter(t => time - t < 1000);
      if (watch.times.length >= clamp(rule.maxPerSec, 1, 10, 10)) {
        watch.tripped = true;
        onDiagnostic("watch 触发频率超过限制：" + (rule.id ?? extra.$watchKey));
        return;
      }
      watch.times.push(time);
      run(rule.do, extra, null, delay ? 1 : depth + 1);
    }
    cancel(watch.handle);
    if (delay) watch.handle = later(fire, delay);
    else fire();
  }

  function updateTimers(env = scope()) {
    if (!active || !ir?.lifecycle) return;
    for (const rule of ir.lifecycle.timers) {
      const timer = timers.get(rule.id) ?? {};
      timers.set(rule.id, timer);
      let enabled = false;
      try { enabled = !!resolveTemplate(rule.when ?? true, env, { budget: newBudget() }); }
      catch (error) { onDiagnostic(error.message); }
      if (!enabled && timer.enabled && (rule.persist ?? "onPause") === "onPause") {
        const patch = {};
        for (const [key, owner] of owners) {
          if (owner !== rule.id) continue;
          patch[key] = ephemeral[key];
          delete ephemeral[key];
          owners.delete(key);
        }
        persisted = { ...persisted, ...patch };
        if (Object.keys(patch).length) onPersist(patch);
      }
      timer.enabled = enabled;
      if (!enabled || isDocumentHidden()) {
        stop(timer.handle);
        timer.handle = null;
      } else if (timer.handle == null) {
        const gen = mountGeneration;
        let last = now();
        timer.handle = repeat(() => {
          if (isStale(gen)) return;
          if (isDocumentHidden()) { updateTimers(); return; }
          const current = now();
          const dt = clamp((current - last) / 1000, 0, 0.25, 0);
          last = current;
          run(rule.do, { $dt: dt, $timerId: rule.id }, rule, 0);
        }, clamp(rule.intervalMs, 50, 60000, 1000));
      }
    }
  }

  function reconcile(before, depth) {
    if (!active || !ir?.lifecycle) return;
    const after = scope();
    updateTimers(after);
    ir.lifecycle.watches.forEach((rule, index) => {
      const keys = rule.key ? [rule.key, ...(rule.keys ?? [])] : rule.keys ?? [];
      const key = keys.find(k => !equal(before[k], after[k]));
      if (key) trigger(rule, index, { $watchKey: key, $prev: before[key] ?? null, $next: after[key] ?? null }, depth);
    });
  }

  function syncPersistedState(next) {
    const before = scope();
    persisted = { ...next };
    reconcile(before, 0);
  }

  function update(message) {
    if (message.id !== id || message.revision !== revision || (settled(status) && !settled(message.status)) ||
        (status !== "streaming" && message.status === "streaming")) {
      reset();
      persisted = {};
      status = undefined;
    }
    const fresh = status === "streaming" && message.status === "done";
    ({ id, revision, status } = message);
    if (nodes !== message.nodes) {
      nodes = message.nodes;
      ir = nodes?.some(node => node.type === "lifecycle") ? compileIR(nodes) : null;
    }
    if (!settled(status)) active = false;
    if (message.state) syncPersistedState(message.state);
    if (fresh) {
      active = true;
      if (ir?.lifecycle) run(ir.lifecycle.onMount, {}, null, 0);
      updateTimers();
    }
  }

  function activateTimers() {
    if (settled(status)) active = true;
    updateTimers();
  }

  return {
    update, syncPersistedState, activateTimers, reset, isStale, getEffectiveState,
    get mountGeneration() { return mountGeneration; },
    visibilityChanged: () => updateTimers(),
    applyUserPatch(patch) {
      editVersion++;
      if (settled(status)) active = true;
      commit(patch, null, 0);
    },
    applyHostPatch: patch => commit(patch, null, 0),
    dispose() { reset(); status = undefined; nodes = ir = undefined; persisted = {}; },
  };
}
