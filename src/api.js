export async function api(path, method = "GET", body, keepalive = false) {
  const response = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    keepalive,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw Object.assign(Error(data?.error || "本地服务请求失败"), {
      status: response.status,
      code: data?.code,
      revision: data?.revision,
    });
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

function currentEntryRevision(id) {
  return pending.get(id)?.revision ?? inflight.get(id)?.revision ?? null;
}

function remember(id) {
  try {
    const rev = currentEntryRevision(id);
    const data = outstanding(id, rev);
    if (Object.keys(data).length) {
      localStorage.setItem(
        prefix + id,
        JSON.stringify(rev != null ? { revision: rev, changes: data } : data),
      );
    } else localStorage.removeItem(prefix + id);
  } catch {}
}

export function discardState(id, minRevision = null) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const p = pending.get(id);
  if (p && (minRevision == null || p.revision == null || p.revision < minRevision)) {
    pending.delete(id);
  }
  const rej = rejected.get(id);
  if (rej && (minRevision == null || rej.revision == null || rej.revision < minRevision)) {
    rejected.delete(id);
  }
  retries.delete(id);
  remember(id);
}

export function outstanding(id, revision = null) {
  const inf = inflight.get(id);
  const pen = pending.get(id);
  const matches = (entry) =>
    entry &&
    (revision == null || entry.revision == null || entry.revision === revision);
  return {
    ...(matches(inf) ? inf.changes : {}),
    ...(matches(pen) ? pen.changes : {}),
  };
}

export function queueState(id, changes, revision = null) {
  const existing = pending.get(id);
  if (
    existing &&
    revision != null &&
    existing.revision != null &&
    revision < existing.revision
  ) {
    return;
  }
  if (
    existing &&
    revision != null &&
    existing.revision != null &&
    revision > existing.revision
  ) {
    discardState(id, revision);
  }
  const merged =
    existing && (revision == null || existing.revision === revision)
      ? { ...existing.changes, ...changes }
      : { ...changes };
  pending.set(id, { revision: revision ?? existing?.revision ?? null, changes: merged });
  remember(id);
  clearTimeout(timers.get(id));
  timers.set(
    id,
    setTimeout(() => flush(id), 160),
  );
}

function flush(id, unload = false, expectedRevision = null) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const entry = pending.get(id);
  const activeInflight = inflight.get(id);
  if (activeInflight) return activeInflight.done;
  if (!entry) {
    const rej = rejected.get(id);
    if (
      rej &&
      (expectedRevision == null ||
        rej.revision == null ||
        rej.revision === expectedRevision)
    ) {
      return rej.result;
    }
    return { ok: true };
  }
  pending.delete(id);
  const write = { revision: entry.revision, changes: entry.changes };
  inflight.set(id, write);
  write.done = saveState(id, entry.changes, entry.revision, unload);
  return write.done;
}

async function saveState(id, delta, revision, unload) {
  let retrying = false;
  let rejection;
  try {
    await api(
      "/api/messages/" + id + "/state",
      "PATCH",
      { changes: delta, ...(revision != null ? { revision } : {}) },
      unload,
    );
    const invalid = rejected.get(id);
    if (invalid && (revision == null || invalid.revision === revision)) {
      for (const key of Object.keys(delta)) invalid.keys.delete(key);
      if (!invalid.keys.size) rejected.delete(id);
    }
    retries.delete(id);
    const currentRejected = rejected.get(id);
    return currentRejected && (revision == null || currentRejected.revision === revision)
      ? currentRejected.result
      : { ok: true };
  } catch (err) {
    if (err.status === 409 && err.code === "stale_revision") {
      // Stale content revision: silently drop outdated patch without locking newer revisions.
      const invalid = rejected.get(id);
      if (invalid && (revision == null || invalid.revision === revision)) {
        rejected.delete(id);
      }
      const p = pending.get(id);
      if (p && revision != null && p.revision === revision) {
        pending.delete(id);
      }
      retries.delete(id);
      return { ok: true, stale: true, revision: err.revision };
    }
    const error = err.message || "状态保存失败";
    const result = { ok: false, error, status: err.status };
    if (err.status >= 400 && err.status < 500) {
      const prev = rejected.get(id);
      const keys = new Set([
        ...(prev && prev.revision === revision ? prev.keys : []),
        ...Object.keys(delta),
      ]);
      rejected.set(id, { revision, keys, result });
      retries.delete(id);
      rejection = revision != null ? { id, error, revision } : { id, error };
      return result;
    }
    retrying = true;
    const newer = pending.get(id);
    if (!newer || newer.revision == null || revision == null || newer.revision === revision) {
      pending.set(id, {
        revision: newer?.revision ?? revision,
        changes: { ...delta, ...(newer?.changes || {}) },
      });
    }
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

export async function flushState(id, revision = null) {
  // An earlier write may already be in flight when a user submits the form.
  let result;
  do {
    result = await flush(id, false, revision);
    if (!result.ok) return result;
  } while (pending.has(id) || inflight.has(id));
  return result;
}

export function flushAll(unload = false) {
  for (const id of [...pending.keys()]) flush(id, unload);
}

export function restorePending() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) {
        const id = key.slice(prefix.length);
        const raw = JSON.parse(localStorage.getItem(key));
        if (raw && typeof raw === "object") {
          if ("changes" in raw && typeof raw.changes === "object" && raw.changes) {
            pending.set(id, {
              revision: Number.isInteger(raw.revision) ? raw.revision : 1,
              changes: raw.changes,
            });
          } else {
            // Migrate pre-v3 legacy localStorage entries to baseline revision 1 so
            // they replay cleanly on un-retried replies and get 409 on retried rev >= 2.
            pending.set(id, { revision: 1, changes: raw });
          }
        }
      }
    }
  } catch {}
  flushAll();
}
window.addEventListener("pagehide", () => flushAll(true));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushAll(true);
});
