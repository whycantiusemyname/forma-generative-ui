export async function api(path, method = "GET", body, keepalive = false) {
  const response = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    keepalive,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw Object.assign(Error(data?.error || "本地服务请求失败"), { status: response.status });
  }
  return response.json();
}
export async function generate(body, onEvent) {
  const response = await fetch("/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json();
    throw Error(data.error || "生成请求失败");
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const name = block.match(/^event: ([\w-]+)$/m)?.[1],
          raw = block.match(/^data: (.+)$/m)?.[1];
        if (name && raw) {
          const item = JSON.parse(raw);
          onEvent(name, item);
          if (name === "finish" || name === "restore") complete = true;
        }
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (!complete) throw Error("生成连接中断，正在恢复已保存的内容。");
}

const rejected = new Map();
const retries = new Map();
const timers = new Map(),
  inflight = new Map(),
  pending = new Map(),
  prefix = "forma.pending.";
function remember(id) {
  try {
    const data = outstanding(id);
    if (Object.keys(data).length)
      localStorage.setItem(prefix + id, JSON.stringify(data));
    else localStorage.removeItem(prefix + id);
  } catch {}
}
export function outstanding(id) {
  return { ...inflight.get(id)?.changes, ...pending.get(id) };
}
export function queueState(id, changes) {
  pending.set(id, { ...pending.get(id), ...changes });
  remember(id);
  clearTimeout(timers.get(id));
  timers.set(
    id,
    setTimeout(() => flush(id), 160),
  );
}
function flush(id, unload = false) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const delta = pending.get(id);
  if (inflight.has(id)) return inflight.get(id).done;
  if (!delta) return rejected.get(id)?.result ?? { ok: true };
  pending.delete(id);
  const write = { changes: delta };
  inflight.set(id, write);
  write.done = saveState(id, delta, unload);
  return write.done;
}
async function saveState(id, delta, unload) {
  let retrying = false;
  let rejection;
  try {
    await api(
      "/api/messages/" + id + "/state",
      "PATCH",
      { changes: delta },
      unload,
    );
    const invalid = rejected.get(id);
    if (invalid) {
      for (const key of Object.keys(delta)) invalid.keys.delete(key);
      if (!invalid.keys.size) rejected.delete(id);
    }
    retries.delete(id);
    return rejected.get(id)?.result ?? { ok: true };
  } catch (err) {
    const error = err.message || "状态保存失败";
    const result = { ok: false, error, status: err.status };
    if (err.status >= 400 && err.status < 500) {
      const keys = new Set([...(rejected.get(id)?.keys || []), ...Object.keys(delta)]);
      rejected.set(id, { keys, result });
      retries.delete(id);
      rejection = { id, error };
      return result;
    }
    retrying = true;
    pending.set(id, { ...delta, ...pending.get(id) });
    const delay = Math.min(30000, (retries.get(id) || 600) * 2);
    if (!retries.has(id))
      window.dispatchEvent(new CustomEvent("forma-save-error"));
    retries.set(id, delay);
    if (!unload) {
      clearTimeout(timers.get(id));
      timers.set(
        id,
        setTimeout(() => flush(id), delay),
      );
    }
    return result;
  } finally {
    inflight.delete(id);
    remember(id);
    if (rejection) window.dispatchEvent(new CustomEvent("forma-state-rejected", { detail: rejection }));
    if (pending.has(id) && !retrying) flush(id, unload);
  }
}
export async function flushState(id) {
  // An earlier write may already be in flight when a user submits the form.
  let result;
  do {
    result = await flush(id);
    if (!result.ok) return result;
  } while (pending.has(id) || inflight.has(id));
  return result;
}
export function flushAll(unload = false) {
  for (const id of pending.keys()) flush(id, unload);
}
export function restorePending() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) {
        const id = key.slice(prefix.length);
        const data = JSON.parse(localStorage.getItem(key));
        if (data && typeof data === "object") pending.set(id, data);
      }
    }
  } catch {}
  flushAll();
}
window.addEventListener("pagehide", () => flushAll(true));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushAll(true);
});
