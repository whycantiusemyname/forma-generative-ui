import React, { useState } from "react";
import {
  X,
  Braces,
  Layers3,
  Timer,
  Box,
  Copy,
  Check,
  Shield,
  ShieldCheck,
  ShieldAlert,
} from "lucide-react";

const COVERAGE_ITEMS = [
  ["static", "静态检查"],
  ["defaultEval", "默认求值"],
  ["scriptedChecks", "动作与工具"],
  ["sandboxCompile", "沙箱编译"],
  ["browserCheck", "浏览器校验"],
];

const BADGE_STYLES = {
  pass: {
    background: "#e7f6ee",
    color: "#1f7a4c",
    border: "1px solid #bde5cf",
  },
  fail: {
    background: "#fdecec",
    color: "#b42318",
    border: "1px solid #f7c5c5",
  },
  skipped: {
    background: "#f1eff4",
    color: "#716b7a",
    border: "1px solid #e2dfe8",
  },
};

const SKIP_LABELS = {
  static_v1: "静态 v1 节点",
  no_sandbox: "无沙箱组件",
  no_dsl_dynamic: "无动态 DSL 构造",
  node_unavailable: "Node 运行时不可用",
  browser_check_disabled: "浏览器校验未开启",
  browser_unavailable: "浏览器校验不可用",
};

function formatDiag(d) {
  if (typeof d === "string") return { loc: "", text: d };
  const loc = [
    d.nodeId ?? d.id ?? d.node,
    d.field ?? d.path,
    d.stage,
    d.line != null ? `L${d.line}${d.column != null ? `:${d.column}` : ""}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const text = d.reason ?? d.message ?? d.label ?? JSON.stringify(d);
  return { loc, text };
}

export function Inspector({ message, model, close, warnings = [], diagnostics = [] }) {
  const [tab, setTab] = useState("tree"),
    [copied, setCopy] = useState(false);
  const original = message?.nodes || [];
  const nodes = message?.displayNodes ?? original,
    events = message?.events || [];
  const verify = message?.verify && typeof message.verify === "object" ? message.verify : null;
  const declarations = nodes.filter((n) => ["state", "computed"].includes(n.type));
  const templates = nodes.filter((n) => !["protocol", "state", "computed"].includes(n.type));
  const v2 = declarations.length || nodes.some((n) =>
    (n.type === "protocol" && n.props?.version === 2) ||
    ["each", "group", "sandbox-app"].includes(n.type) ||
    Object.hasOwn(n, "when") ||
    n.props?.on ||
    n.props?.when !== undefined
  );
  const issues = [...diagnostics, ...events.filter((e) => e.kind === "diagnostic")
    .map((e) => e.diagnostic ?? e)].slice(0, 30);
  const usage = events.filter(
    (e) => e.kind === "usage" && Number.isFinite(e.tokens),
  );
  const depth = new Map([["root", -1]]);
  const source = JSON.stringify(
    { nodes: original, state: message?.state || {} },
    null,
    2,
  );
  const verifyBlocking = Array.isArray(verify?.blocking) ? verify.blocking : [];
  const verifyWarnings = Array.isArray(verify?.warnings) ? verify.warnings : [];
  const skipReasons = Array.isArray(verify?.skipReasons) ? verify.skipReasons : [];
  const sourceHashes = verify?.sourceHashes && typeof verify.sourceHashes === "object"
    ? Object.entries(verify.sourceHashes)
    : [];
  const VerifyIcon = !verify ? Shield : verify.ok ? ShieldCheck : ShieldAlert;

  return (
    <aside className="inspector" aria-label="运行检查器">
      <header>
        <div>
          <Braces size={18} />
          <strong>运行检查器</strong>
        </div>
        <button className="icon-button" aria-label="关闭检查器" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {message ? (
        <>
          <div className="inspect-meta">
            <small>回答来源</small>
            <strong>
              {message.status === "example" ? "内置交互示例" : model}
            </strong>
            {message.displayNodes && (
              <>
                <small>历史显示</small>
                <strong>已适配新版图表，“描述”保留原始节点</strong>
              </>
            )}
            <small>协议版本</small>
            <strong>
              DSL v{v2 ? 2 : 1} · rev {message.revision ?? 1}
            </strong>
            <small>界面运行器</small>
            <strong>Web Worker</strong>
            {verify && (
              <>
                <small>交付校验</small>
                <strong
                  style={{
                    color: verify.ok ? "#1f7a4c" : "#b42318",
                  }}
                >
                  Tier {verify.tier ?? 0} · {verify.ok ? "通过" : "阻断"}
                  {Number.isFinite(verify.durationMs)
                    ? ` (${verify.durationMs} ms)`
                    : ""}
                </strong>
              </>
            )}
            {usage.length > 0 && (
              <>
                <small>模型输入</small>
                <strong>
                  {usage.reduce((a, v) => a + v.tokens, 0).toLocaleString()}{" "}
                  token · {usage.length} 次调用
                </strong>
              </>
            )}
          </div>
          <div className="ins-tabs" role="tablist">
            {[
              ["tree", "组件树"],
              ["verify", verify && !verify.ok ? `校验 (${verifyBlocking.length || "!"})` : "校验"],
              ["events", "事件"],
              ["json", "描述"],
            ].map(([k, label]) => (
              <button
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                key={k}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="inspect-scroll">
            {warnings.length > 0 && (
              <p className="widget-notice">{warnings.join(" · ")}</p>
            )}
            {tab === "tree" && (
              <>
                {declarations.length > 0 && <>
                  <h4>声明元节点</h4>
                  {declarations.map((n) => <div className="tree-row" key={n.id}>
                    <code>{n.type}</code><small>{n.id}</small>
                  </div>)}
                </>}
                <div className="section-tag">
                  <Layers3 size={14} /> {templates.length} 个视觉模板节点
                </div>
                {templates.map((n) => {
                  const d = (depth.get(n.parent) ?? -1) + 1;
                  depth.set(n.id, d);
                  return (
                    <div
                      className="tree-row"
                      key={n.id}
                      style={{ paddingLeft: 8 + Math.min(d, 8) * 12 }}
                    >
                      <Box size={13} />
                      <code>{n.type}</code>
                      <small>{n.props?.label || n.props?.title || n.id}</small>
                    </div>
                  );
                })}
                {!templates.length && (
                  <p className="subtle">这条回答没有交互组件。</p>
                )}
                {issues.length > 0 && <>
                  <h4>运行诊断（最多 30 条）</h4>
                  {issues.map((d, i) => {
                    const { loc, text } = formatDiag(d);
                    return (
                      <p key={i}>
                        {loc && <code>{loc}</code>}{" "}{text}
                      </p>
                    );
                  })}
                </>}
                <h4>当前控件状态</h4>
                {Object.keys(message.state || {}).length ? (
                  <pre className="state-pre">
                    {JSON.stringify(message.state, null, 2)}
                  </pre>
                ) : (
                  <p className="subtle">尚未更改默认值。</p>
                )}
              </>
            )}
            {tab === "verify" && (
              <div className="verify-panel" aria-label="校验报告">
                <div className="section-tag" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <VerifyIcon size={14} />
                  <span>
                    {verify
                      ? `Tier ${verify.tier ?? 0} · ${verify.ok ? "校验通过" : "存在阻断问题"} · rev ${verify.revision ?? 1}`
                      : "交付校验报告"}
                  </span>
                </div>
                {verify ? (
                  <>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        marginBottom: 12,
                      }}
                    >
                      {COVERAGE_ITEMS.map(([key, label]) => {
                        const status = verify.coverage?.[key] || "skipped";
                        const style = BADGE_STYLES[status] || BADGE_STYLES.skipped;
                        return (
                          <span
                            key={key}
                            data-coverage-key={key}
                            data-coverage-status={status}
                            style={{
                              ...style,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              padding: "2px 8px",
                              borderRadius: 999,
                              fontSize: 11,
                              lineHeight: 1.5,
                            }}
                          >
                            <span>{label}</span>
                            <code style={{ fontFamily: "var(--mono)", fontSize: 10 }}>
                              {status}
                            </code>
                          </span>
                        );
                      })}
                    </div>

                    {skipReasons.length > 0 && (
                      <>
                        <h4>跳过原因</h4>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                          {skipReasons.map((reason) => (
                            <code
                              key={reason}
                              style={{
                                fontSize: 11,
                                padding: "2px 6px",
                                borderRadius: 6,
                                background: "#f2eff5",
                                color: "#63566f",
                                fontFamily: "var(--mono)",
                              }}
                              title={SKIP_LABELS[reason] || reason}
                            >
                              {reason}
                              {SKIP_LABELS[reason] ? ` (${SKIP_LABELS[reason]})` : ""}
                            </code>
                          ))}
                        </div>
                      </>
                    )}

                    <h4>阻断诊断（{verifyBlocking.length}）</h4>
                    {verifyBlocking.length > 0 ? (
                      verifyBlocking.map((d, i) => {
                        const { loc, text } = formatDiag(d);
                        return (
                          <p
                            key={i}
                            style={{
                              fontSize: 12,
                              lineHeight: 1.55,
                              color: "#9f221b",
                              background: "#fdf2f2",
                              border: "1px solid #f7d4d4",
                              borderRadius: 7,
                              padding: "6px 8px",
                              marginBottom: 6,
                            }}
                          >
                            {loc && <code>{loc}</code>}{" "}{text}
                          </p>
                        );
                      })
                    ) : (
                      <p className="subtle">无阻断错误。</p>
                    )}

                    {verifyWarnings.length > 0 && (
                      <>
                        <h4>校验警告（{verifyWarnings.length}）</h4>
                        {verifyWarnings.map((d, i) => {
                          const { loc, text } = formatDiag(d);
                          return (
                            <p
                              key={i}
                              className="widget-notice"
                              style={{ fontSize: 12, padding: "6px 8px", marginBottom: 6 }}
                            >
                              {loc && <code>{loc}</code>}{" "}{text}
                            </p>
                          );
                        })}
                      </>
                    )}

                    {sourceHashes.length > 0 && (
                      <>
                        <h4>沙箱源码指纹</h4>
                        {sourceHashes.map(([nodeId, hash]) => (
                          <div className="tree-row" key={nodeId}>
                            <code>{nodeId}</code>
                            <small title={hash}>{String(hash).slice(0, 16)}…</small>
                          </div>
                        ))}
                      </>
                    )}
                  </>
                ) : (
                  <p className="subtle">
                    {message.status === "streaming"
                      ? "回答生成完成后将自动执行分级校验…"
                      : "这条回答尚未生成校验报告。"}
                  </p>
                )}
              </div>
            )}
            {tab === "events" && (
              <>
                <div className="section-tag">
                  <Timer size={14} /> 生成记录
                </div>
                {events.length ? (
                  events.map((e, i) => (
                    <div className="event-row" key={i}>
                      <i
                        style={
                          e.kind === "verify"
                            ? { background: e.ok ? "#2e9b64" : "#d9433b" }
                            : undefined
                        }
                      />
                      <span>
                        {e.label}
                        {e.kind === "verify" && Number.isFinite(e.durationMs)
                          ? ` · ${e.durationMs} ms`
                          : ""}
                      </span>
                      <code>{(e.ms / 1000).toFixed(2)} s</code>
                    </div>
                  ))
                ) : (
                  <p className="subtle">
                    {message.status === "example"
                      ? "这是预置示例。发送新消息后，这里会记录真实的流式事件。"
                      : "等待第一条生成事件…"}
                  </p>
                )}
              </>
            )}
            {tab === "json" && (
              <>
                <div className="section-tag">
                  组件描述
                  <button
                    className="icon-button"
                    aria-label="复制组件描述"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(source);
                        setCopy(true);
                        setTimeout(() => setCopy(false), 1000);
                      } catch {}
                    }}
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                  </button>
                </div>
                <pre className="source-pre">{source}</pre>
              </>
            )}
          </div>
        </>
      ) : (
        <p className="subtle pad">发送消息后即可查看回答的组件与事件。</p>
      )}
    </aside>
  );
}
