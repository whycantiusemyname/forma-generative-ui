import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import {
  ALLOWED_SANDBOX_CAPABILITIES,
  canRunSandboxApp,
  canonicalJson,
  sandboxSourceHash,
} from "./sandbox-contract.js";
import { assertProtocolJson } from "./runtime-core.js";
import "./sandbox-app.css";

export const SANDBOX_MIN_HEIGHT = 160;
export const SANDBOX_MAX_HEIGHT = 1200;
export const SANDBOX_DEFAULT_HEIGHT = 360;
export const SANDBOX_SAVE_THROTTLE_MS = 150;

export const SANDBOX_REASON_META = Object.freeze({
  streaming: {
    badge: "生成中",
    title: "内容仍在生成中，暂未启动沙箱",
    detail: "等待生成完成并通过校验后，沙箱应用才会自动挂载运行。",
  },
  not_ready: {
    badge: "未就绪",
    title: "回答尚未处于可运行状态",
    detail: "仅当回答已完成或为内置已验证示例时，才允许挂载隔离沙箱。",
  },
  missing_report: {
    badge: "缺少校验",
    title: "缺少有效的服务端校验报告",
    detail: "未收到完整的静态与编译校验结果，已阻止沙箱挂载。",
  },
  revision_mismatch: {
    badge: "版本不匹配",
    title: "校验报告版本与当前回答不一致",
    detail: "回答已重试或更新，旧版本的校验报告不可用于放行当前沙箱。",
  },
  source_mismatch: {
    badge: "源码不一致",
    title: "源码指纹与校验报告不匹配",
    detail: "当前节点的 HTML/CSS/JS 或配置与已签核指纹不同，已拒绝运行。",
  },
  blocking_errors: {
    badge: "校验未通过",
    title: "存在阻断级校验诊断，已阻止运行",
    detail: "请查看下方诊断信息或切换至只读源码视图进行排查。",
  },
  required_check_skipped: {
    badge: "必检跳过",
    title: "必需的校验环节被跳过，禁止运行",
    detail: "静态检查、沙箱编译检查（及混合回答默认求值检查）均需通过后方可运行。",
  },
  verified: {
    badge: "已通过校验",
    title: "已通过隔离校验",
    detail: "沙箱在无同源权限、无网络连接的独立 iframe 中运行。",
  },
});

const ALLOWED_CAP_SET = new Set(ALLOWED_SANDBOX_CAPABILITIES);

function normalizeNodeForHash(node) {
  if (!node || typeof node !== "object") return {};
  const nodeId = typeof node.templateId === "string" ? node.templateId : node.id;
  return { ...node, id: nodeId };
}

export function sandboxMountKey(node, reloadNonce = 0) {
  return `${sandboxSourceHash(normalizeNodeForHash(node))}:${reloadNonce}`;
}

export function filterAuthorizedCapabilities(requested) {
  const authorized = [];
  const denied = [];
  if (!Array.isArray(requested)) {
    return { authorized, denied };
  }
  const seenAllowed = new Set();
  const seenDenied = new Set();
  for (const item of requested) {
    if (typeof item !== "string") continue;
    const cap = item.trim();
    if (!cap) continue;
    if (ALLOWED_CAP_SET.has(cap)) {
      if (!seenAllowed.has(cap)) {
        seenAllowed.add(cap);
        authorized.push(cap);
      }
    } else if (!seenDenied.has(cap)) {
      seenDenied.add(cap);
      denied.push(cap);
    }
  }
  return { authorized, denied };
}

export function clampSandboxHeight(height, fallback = SANDBOX_DEFAULT_HEIGHT) {
  let value = height;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    value =
      typeof fallback === "number" && Number.isFinite(fallback)
        ? fallback
        : SANDBOX_DEFAULT_HEIGHT;
  }
  return Math.min(
    SANDBOX_MAX_HEIGHT,
    Math.max(SANDBOX_MIN_HEIGHT, Math.round(value)),
  );
}

export function createStateThrottler(
  commitFn,
  {
    intervalMs = SANDBOX_SAVE_THROTTLE_MS,
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  } = {},
) {
  const minInterval = Math.max(
    SANDBOX_SAVE_THROTTLE_MS,
    typeof intervalMs === "number" && Number.isFinite(intervalMs)
      ? intervalMs
      : SANDBOX_SAVE_THROTTLE_MS,
  );
  let lastCommitAt = -Infinity;
  let timerId = null;
  let hasPending = false;
  let pendingValue;

  function flush() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    if (!hasPending) return false;
    const value = pendingValue;
    pendingValue = undefined;
    hasPending = false;
    lastCommitAt = now();
    commitFn(value);
    return true;
  }

  function push(value) {
    const current = now();
    const elapsed = current - lastCommitAt;
    if (elapsed >= minInterval) {
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
      hasPending = false;
      pendingValue = undefined;
      lastCommitAt = current;
      commitFn(value);
      return "immediate";
    }
    pendingValue = value;
    hasPending = true;
    if (timerId === null) {
      const wait = Math.max(1, minInterval - elapsed);
      timerId = setTimer(() => {
        timerId = null;
        if (!hasPending) return;
        const next = pendingValue;
        pendingValue = undefined;
        hasPending = false;
        lastCommitAt = now();
        commitFn(next);
      }, wait);
    }
    return "queued";
  }

  function cancel() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
    hasPending = false;
    pendingValue = undefined;
  }

  return { push, flush, cancel };
}

export function handleSandboxMessage(event, ctx) {
  if (!event || !ctx || !ctx.contentWindow) {
    return { handled: false, reason: "no_window" };
  }
  if (event.source !== ctx.contentWindow) {
    return { handled: false, reason: "source_mismatch" };
  }
  const data = event.data;
  if (!data || typeof data !== "object" || typeof data.type !== "string") {
    return { handled: false, reason: "invalid_message" };
  }
  if (!data.type.startsWith("forma-sandbox:")) {
    return { handled: false, reason: "ignored_type" };
  }

  if (data.type === "forma-sandbox:ready") {
    if (ctx.initialized) {
      return { handled: false, reason: "already_initialized" };
    }
    ctx.onReady?.();
    return { handled: true, action: "init" };
  }

  if (
    typeof ctx.activeToken !== "string" ||
    !ctx.activeToken ||
    data.token !== ctx.activeToken
  ) {
    return { handled: false, reason: "token_mismatch" };
  }

  const rawCaps = Array.isArray(ctx.authorizedCaps)
    ? ctx.authorizedCaps
    : ctx.authorizedCaps instanceof Set
      ? [...ctx.authorizedCaps]
      : [];
  const capSet = new Set(filterAuthorizedCapabilities(rawCaps).authorized);

  if (data.type === "forma-sandbox:saveState") {
    if (!capSet.has("state")) {
      return { handled: false, reason: "capability_denied" };
    }
    if (typeof ctx.bind !== "string" || !ctx.bind) {
      return { handled: false, reason: "missing_bind" };
    }
    try {
      assertProtocolJson(data.state);
    } catch (err) {
      return {
        handled: false,
        reason: "invalid_state",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    ctx.onSaveState?.(data.state);
    return { handled: true, action: "saveState", state: data.state };
  }

  if (data.type === "forma-sandbox:resize") {
    if (!capSet.has("resize")) {
      return { handled: false, reason: "capability_denied" };
    }
    if (typeof data.height !== "number" || !Number.isFinite(data.height)) {
      return { handled: false, reason: "invalid_height" };
    }
    const height = clampSandboxHeight(data.height);
    ctx.onResize?.(height);
    return { handled: true, action: "resize", height };
  }

  if (data.type === "forma-sandbox:error") {
    const message =
      typeof data.message === "string" && data.message.trim()
        ? data.message.slice(0, 500)
        : "沙箱运行发生未知错误";
    const stack = typeof data.stack === "string" ? data.stack.slice(0, 2000) : "";
    const errorInfo = { message, stack };
    ctx.onError?.(errorInfo);
    return { handled: true, action: "error", error: errorInfo };
  }

  return { handled: false, reason: "unsupported_type" };
}

function createSandboxToken() {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const buf = new Uint8Array(16);
    cryptoObj.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `sb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function detectTheme(el) {
  if (!el || typeof window === "undefined") return "dark";
  const themed = el.closest?.("[data-theme]");
  if (themed) {
    const val = themed.getAttribute("data-theme");
    if (val === "light" || val === "dark") return val;
  }
  try {
    const cs = window.getComputedStyle(el).colorScheme;
    if (cs === "light") return "light";
  } catch {}
  return "dark";
}

function formatDiagnostic(item, idx) {
  if (typeof item === "string") {
    return { key: `diag-${idx}`, code: "", text: item };
  }
  if (item && typeof item === "object") {
    const code = typeof item.code === "string" ? item.code : "";
    const where = [item.nodeId, item.path].filter(Boolean).join(" · ");
    const msg =
      typeof item.message === "string"
        ? item.message
        : typeof item.error === "string"
          ? item.error
          : JSON.stringify(item);
    return {
      key: `diag-${idx}-${code}`,
      code,
      text: where ? `${where}: ${msg}` : msg,
    };
  }
  return { key: `diag-${idx}`, code: "", text: String(item) };
}

function SandboxSourceView({ html, css, js, initialState }) {
  const [copied, setCopied] = useState("");
  const copyTimerRef = useRef(null);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const sections = useMemo(() => {
    const list = [];
    if (html) list.push({ key: "html", label: "HTML", text: html });
    if (css) list.push({ key: "css", label: "CSS", text: css });
    if (js) list.push({ key: "js", label: "JavaScript", text: js });
    if (initialState !== null && initialState !== undefined) {
      try {
        list.push({
          key: "initialState",
          label: "Initial State (JSON)",
          text: JSON.stringify(initialState, null, 2),
        });
      } catch {}
    }
    return list;
  }, [html, css, js, initialState]);

  async function handleCopy(key, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(""), 1200);
    } catch {
      setCopied("");
    }
  }

  if (!sections.length) {
    return (
      <div className="sandbox-app-source">
        <p className="sandbox-app-empty-source">当前沙箱节点没有可展示的源码内容。</p>
      </div>
    );
  }

  return (
    <div className="sandbox-app-source" data-sandbox-source-view="readonly">
      {sections.map((section) => (
        <section key={section.key} className="sandbox-app-source-block">
          <header>
            <span>{section.label}</span>
            <button
              type="button"
              className="sandbox-app-btn"
              aria-label={`复制 ${section.label}`}
              onClick={() => handleCopy(section.key, section.text)}
            >
              {copied === section.key ? <Check size={13} /> : <Copy size={13} />}
              {copied === section.key ? "已复制" : "复制"}
            </button>
          </header>
          <pre>
            <code>{section.text}</code>
          </pre>
        </section>
      ))}
    </div>
  );
}

export function SandboxApp({
  node,
  message,
  value,
  defaultValue,
  onChange,
  onReset,
}) {
  const props = node && typeof node.props === "object" && node.props ? node.props : {};
  const nodeId =
    typeof node?.templateId === "string"
      ? node.templateId
      : typeof node?.id === "string"
        ? node.id
        : "";
  const title =
    typeof props.title === "string" && props.title.trim()
      ? props.title.trim()
      : "交互沙箱应用";
  const summary = typeof props.summary === "string" ? props.summary.trim() : "";
  const bind = typeof props.bind === "string" ? props.bind.trim() : "";
  const html = typeof props.html === "string" ? props.html : "";
  const css = typeof props.css === "string" ? props.css : "";
  const js = typeof props.js === "string" ? props.js : "";

  const initialState =
    defaultValue !== undefined
      ? defaultValue
      : props.initialState !== undefined
        ? props.initialState
        : null;
  const currentState = value !== undefined ? value : initialState;

  const gate = useMemo(() => canRunSandboxApp(message, node), [message, node]);

  const requestedCaps = Array.isArray(props.capabilities)
    ? props.capabilities
    : bind
      ? ["state", "resize"]
      : ["resize"];
  const { authorized: authorizedCaps, denied: deniedCaps } = useMemo(
    () => filterAuthorizedCapabilities(requestedCaps),
    [JSON.stringify(requestedCaps)],
  );

  const [viewMode, setViewMode] = useState("run");
  const [paused, setPaused] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [height, setHeight] = useState(() =>
    clampSandboxHeight(props.height, SANDBOX_DEFAULT_HEIGHT),
  );
  const [runtimeError, setRuntimeError] = useState(null);

  const mountKey = useMemo(
    () => sandboxMountKey(node, reloadNonce),
    [node, reloadNonce],
  );

  const shellRef = useRef(null);
  const iframeRef = useRef(null);
  const activeTokenRef = useRef("");
  const initializedRef = useRef(false);
  const throttlerRef = useRef(null);
  const lastCommittedJsonRef = useRef("");
  const latestRef = useRef({
    html,
    css,
    js,
    currentState,
    authorizedCaps,
    bind,
    onChange,
  });
  latestRef.current = {
    html,
    css,
    js,
    currentState,
    authorizedCaps,
    bind,
    onChange,
  };

  useEffect(() => {
    initializedRef.current = false;
    activeTokenRef.current = "";
    setRuntimeError(null);

    if (!gate.allowed || paused) {
      throttlerRef.current?.cancel();
      throttlerRef.current = null;
      return undefined;
    }

    const token = createSandboxToken();
    activeTokenRef.current = token;

    const throttler = createStateThrottler((nextState) => {
      const { bind: currentBind, onChange: commitChange } = latestRef.current;
      if (!currentBind || typeof commitChange !== "function") return;
      try {
        assertProtocolJson(nextState);
      } catch (err) {
        setRuntimeError({
          message:
            err instanceof Error ? err.message : "沙箱状态不符合协议 JSON 约束",
          stack: "",
        });
        return;
      }
      lastCommittedJsonRef.current = canonicalJson(nextState);
      latestRef.current.currentState = nextState;
      commitChange({ [currentBind]: nextState });
    });
    throttlerRef.current = throttler;

    function onWindowMessage(event) {
      const iframe = iframeRef.current;
      if (!iframe || !iframe.contentWindow) return;
      handleSandboxMessage(event, {
        contentWindow: iframe.contentWindow,
        activeToken: activeTokenRef.current,
        authorizedCaps: latestRef.current.authorizedCaps,
        bind: latestRef.current.bind,
        initialized: initializedRef.current,
        onReady() {
          initializedRef.current = true;
          const snap = latestRef.current;
          lastCommittedJsonRef.current = canonicalJson(snap.currentState);
          iframe.contentWindow.postMessage(
            {
              type: "forma-sandbox:init",
              token: activeTokenRef.current,
              html: snap.html,
              css: snap.css,
              js: snap.js,
              state: snap.currentState,
              theme: detectTheme(shellRef.current),
              capabilities: snap.authorizedCaps,
            },
            "*",
          );
        },
        onSaveState(nextState) {
          throttler.push(nextState);
        },
        onResize(nextHeight) {
          setHeight(nextHeight);
        },
        onError(errorInfo) {
          setRuntimeError(errorInfo);
        },
      });
    }

    window.addEventListener("message", onWindowMessage);
    return () => {
      window.removeEventListener("message", onWindowMessage);
      throttler.cancel();
      throttlerRef.current = null;
      activeTokenRef.current = "";
      initializedRef.current = false;
    };
  }, [gate.allowed, paused, mountKey]);

  useEffect(() => {
    if (!gate.allowed || paused || !initializedRef.current) return;
    const iframe = iframeRef.current;
    const token = activeTokenRef.current;
    if (!iframe || !iframe.contentWindow || !token) return;
    const nextJson = canonicalJson(currentState);
    if (nextJson === lastCommittedJsonRef.current) return;
    lastCommittedJsonRef.current = nextJson;
    iframe.contentWindow.postMessage(
      {
        type: "forma-sandbox:state",
        token,
        state: currentState,
      },
      "*",
    );
  }, [gate.allowed, paused, value]);

  function handlePauseToggle() {
    if (paused) {
      throttlerRef.current?.cancel();
      setRuntimeError(null);
      setPaused(false);
      setViewMode("run");
      setReloadNonce((n) => n + 1);
    } else {
      // Flush latest queued state within the same content revision before unmounting.
      throttlerRef.current?.flush();
      activeTokenRef.current = "";
      initializedRef.current = false;
      setPaused(true);
    }
  }

  function handleReload() {
    throttlerRef.current?.flush();
    setRuntimeError(null);
    setPaused(false);
    setViewMode("run");
    setReloadNonce((n) => n + 1);
  }

  function handleResetState() {
    throttlerRef.current?.cancel();
    const hadError = Boolean(runtimeError);
    setRuntimeError(null);
    lastCommittedJsonRef.current = canonicalJson(initialState);
    if (bind && typeof onChange === "function") {
      try {
        assertProtocolJson(initialState);
        onChange({ [bind]: initialState });
      } catch {}
    }
    onReset?.(initialState);

    if (!gate.allowed) return;
    if (
      !paused &&
      !hadError &&
      initializedRef.current &&
      iframeRef.current?.contentWindow &&
      activeTokenRef.current
    ) {
      iframeRef.current.contentWindow.postMessage(
        {
          type: "forma-sandbox:reset",
          token: activeTokenRef.current,
          state: initialState,
        },
        "*",
      );
    } else if (!paused) {
      setReloadNonce((n) => n + 1);
    }
  }

  const reasonMeta =
    SANDBOX_REASON_META[gate.reason] || SANDBOX_REASON_META.missing_report;
  const blockingDiagnostics = Array.isArray(message?.verify?.blocking)
    ? message.verify.blocking.map(formatDiagnostic)
    : [];

  const statusTone = !gate.allowed
    ? "blocked"
    : runtimeError
      ? "error"
      : paused
        ? "paused"
        : "running";
  const statusLabel = !gate.allowed
    ? reasonMeta.badge
    : runtimeError
      ? "运行出错"
      : paused
        ? "已暂停"
        : "运行中";

  return (
    <section
      ref={shellRef}
      className="sandbox-app"
      data-sandbox-id={nodeId}
      data-sandbox-allowed={gate.allowed ? "true" : "false"}
      data-sandbox-reason={gate.reason}
      aria-label={title}
    >
      <header className="sandbox-app-header">
        <div className="sandbox-app-meta">
          <div className="sandbox-app-title-row">
            <h3 className="sandbox-app-title">{title}</h3>
            <span className="sandbox-app-pill" data-tone={statusTone}>
              {statusLabel}
            </span>
          </div>
          {summary ? <p className="sandbox-app-summary">{summary}</p> : null}
        </div>
        <div className="sandbox-app-toolbar" role="toolbar" aria-label="沙箱控制">
          <div className="sandbox-app-segment" role="group" aria-label="视图切换">
            <button
              type="button"
              aria-pressed={viewMode === "run"}
              onClick={() => setViewMode("run")}
            >
              {gate.allowed ? <Play size={13} /> : <ShieldAlert size={13} />}
              {gate.allowed ? "运行" : "状态"}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "source"}
              onClick={() => setViewMode("source")}
            >
              <Code2 size={13} />
              源码
            </button>
          </div>
          {gate.allowed ? (
            <>
              <button
                type="button"
                className={
                  paused ? "sandbox-app-btn" : "sandbox-app-btn sandbox-app-btn-danger"
                }
                aria-label={paused ? "恢复运行沙箱" : "暂停并卸载沙箱"}
                onClick={handlePauseToggle}
              >
                {paused ? <Play size={13} /> : <Pause size={13} />}
                {paused ? "恢复" : "暂停/卸载"}
              </button>
              <button
                type="button"
                className="sandbox-app-btn"
                aria-label="重载沙箱"
                onClick={handleReload}
              >
                <RefreshCw size={13} />
                重载
              </button>
              <button
                type="button"
                className="sandbox-app-btn"
                aria-label="重置沙箱状态"
                onClick={handleResetState}
              >
                <RotateCcw size={13} />
                重置状态
              </button>
            </>
          ) : null}
        </div>
      </header>

      {deniedCaps.length > 0 ? (
        <div className="sandbox-app-notice" role="status">
          <ShieldAlert size={14} />
          <span>
            已忽略未授权能力：{deniedCaps.join("、")}（仅允许{" "}
            {ALLOWED_SANDBOX_CAPABILITIES.join("、")}）
          </span>
        </div>
      ) : null}

      {runtimeError && gate.allowed ? (
        <div className="sandbox-app-error" role="alert">
          <div className="sandbox-app-error-head">
            <span>沙箱运行错误：{runtimeError.message}</span>
            <button
              type="button"
              className="sandbox-app-btn"
              onClick={handleReload}
            >
              重载恢复
            </button>
          </div>
          {runtimeError.stack ? (
            <details>
              <summary>查看堆栈</summary>
              <pre>{runtimeError.stack}</pre>
            </details>
          ) : null}
        </div>
      ) : null}

      {!gate.allowed ? (
        viewMode === "source" ? (
          <SandboxSourceView
            html={html}
            css={css}
            js={js}
            initialState={initialState}
          />
        ) : (
          <div className="sandbox-app-status-panel" data-sandbox-blocked={gate.reason}>
            <p className="sandbox-app-reason">{reasonMeta.title}</p>
            <p className="sandbox-app-reason-hint">{reasonMeta.detail}</p>
            {blockingDiagnostics.length > 0 ? (
              <ul className="sandbox-app-diagnostics" aria-label="阻断诊断列表">
                {blockingDiagnostics.map((item) => (
                  <li key={item.key}>
                    {item.code ? <code>{item.code}</code> : null}
                    <span>{item.text}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="sandbox-app-status-actions">
              <button
                type="button"
                className="sandbox-app-btn"
                onClick={() => setViewMode("source")}
              >
                <Code2 size={13} />
                查看只读源码
              </button>
            </div>
          </div>
        )
      ) : paused ? (
        viewMode === "source" ? (
          <SandboxSourceView
            html={html}
            css={css}
            js={js}
            initialState={initialState}
          />
        ) : (
          <div className="sandbox-app-status-panel" data-sandbox-paused="true">
            <p className="sandbox-app-reason">沙箱已暂停并卸载</p>
            <p className="sandbox-app-reason-hint">
              已销毁隔离 iframe 以释放运行资源。点击下方按钮可重新启动。
            </p>
            <div className="sandbox-app-status-actions">
              <button
                type="button"
                className="sandbox-app-btn"
                onClick={handlePauseToggle}
              >
                <Play size={13} />
                恢复运行
              </button>
            </div>
          </div>
        )
      ) : (
        <>
          <div className="sandbox-app-stage" hidden={viewMode !== "run"}>
            <iframe
              key={mountKey}
              ref={iframeRef}
              className="sandbox-app-frame"
              src="/sandbox/runner.html"
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              title={title}
              style={{ height: `${height}px` }}
            />
          </div>
          {viewMode === "source" ? (
            <SandboxSourceView
              html={html}
              css={css}
              js={js}
              initialState={initialState}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
