import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import MarkdownView, { defaultUrlTransform } from "react-markdown";
import { svgPicture, remarkSvgImages } from "./svg";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { Extra, validUrl } from "./more-widgets";
import { Countdown, EditableList } from "./activities";
import { canonical, surface, textStyle, limit } from "./variants";
import { FragmentView, ChoiceSearch } from "./layers";
import { executeAction } from "./runtime-core";
import { createLifecycleScheduler } from "./scheduler";
import { runHostOps } from "./host-actions";
import { createToolBroker } from "./tool-broker";
import { api, outstanding } from "./api";
import { SemanticTable } from "./semantic-table";
import { SeriesChart } from "./series-chart";
import { chartDefaults } from "./chart-bindings";
import { ChartExplorer } from "./chart-explorer";
import { MotionMedia } from "./motion-media";
import { Flight } from "./travel";
import { SandboxApp } from "./sandbox-app";
import katex from "katex";
import "katex/dist/katex.min.css";
import {
  RotateCcw,
  Maximize2,
  Minimize2,
  Check,
  CircleHelp,
  ChevronDown,
  Info,
  Copy,
  FlipHorizontal2,
} from "lucide-react";
import { Glyph, toneColor } from "./icons";
import { Plot, Bars, Donut, Vector, Matrix } from "./charts";

const str = (v) => (v == null ? "" : typeof v === "object" ? "" : String(v));
const opts = (p) =>
  (Array.isArray(p.options) ? p.options : [])
    .slice(0, 80)
    .map((v) =>
      typeof v === "object" && v
        ? { label: str(v.label ?? v.value), value: v.value }
        : { label: str(v), value: v },
    );
const toneName = (v) =>
  ["blue", "teal", "amber", "rose", "green", "violet"].includes(v)
    ? v
    : "neutral";
function SvgCode({ picture, source }) {
  const [preview, setPreview] = useState(true);
  const [copied, setCopied] = useState(false);
  return (
    <section className="prose-code svg-code">
      <header>
        <span>SVG</span>
        <div>
          <button
            type="button"
            aria-pressed={preview}
            onClick={() => setPreview(true)}
          >
            预览
          </button>
          <button
            type="button"
            aria-pressed={!preview}
            onClick={() => setPreview(false)}
          >
            源码
          </button>
          <button
            type="button"
            title="复制 SVG 源码"
            aria-label="复制 SVG 源码"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(source);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
      </header>
      {preview ? (
        <img className="svg-preview" src={picture.src} alt={picture.label} />
      ) : (
        <pre>
          <code>{source}</code>
        </pre>
      )}
    </section>
  );
}
function svgSourceText(n) {
  return n.type === "text"
    ? n.value
    : (n.children || []).map(svgSourceText).join("");
}
function svgCodePicture(source, language) {
  if (
    !/^(svg|xml|html|)$/i.test(language || "") ||
    !source.trimStart().startsWith("<")
  )
    return null;
  return svgPicture(source);
}
function ProseCode({ children, node, chat = true }) {
  const ref = useRef(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const language = node?.children?.[0]?.properties?.className
    ?.find((name) => name.startsWith("language-"))
    ?.slice(9);
  const source = svgSourceText(node);
  const picture = useMemo(
    () => svgCodePicture(source, language),
    [source, language],
  );
  if (picture) return <SvgCode picture={picture} source={source} />;
  if (!chat) return <pre>{children}</pre>;
  async function copyCode() {
    try {
      await navigator.clipboard.writeText(ref.current.textContent);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1200);
    } catch {}
  }
  return (
    <section className="prose-code">
      <header>
        <span>{language || "Code"}</span>
        <button type="button" onClick={copyCode}>
          {copied ? <Check size={14} /> : <Copy size={14} />}{" "}
          {copied ? "Copied" : "Copy code"}
        </button>
      </header>
      <pre ref={ref}>{children}</pre>
    </section>
  );
}
export function Markdown({ text, chat = false }) {
  const components = useMemo(
    () => ({
      pre: ({ node, children }) => (
        <ProseCode node={node} chat={chat}>
          {children}
        </ProseCode>
      ),
      a: ({ children, href }) => (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      ),
      img: ({ src, alt, title }) =>
        src ? (
          <img
            className="markdown-image"
            src={src}
            alt={alt || ""}
            title={title}
            referrerPolicy="no-referrer"
          />
        ) : (
          <span>{alt}</span>
        ),
    }),
    [chat],
  );
  return (
    <div className="markdown">
      <MarkdownView
        remarkPlugins={[remarkGfm, remarkMath, remarkSvgImages]}
        urlTransform={(url, key, node) =>
          key === "src" && node.tagName === "img"
            ? validUrl(url, true) || ""
            : defaultUrlTransform(url)
        }
        rehypePlugins={[
          [rehypeKatex, { trust: false, maxExpand: 300, maxSize: 12 }],
          ...(chat ? [rehypeHighlight] : []),
        ]}
        components={components}
      >
        {str(text)}
      </MarkdownView>
    </div>
  );
}
function Equation({ p }) {
  const formula = str(p.latex ?? p.text).slice(0, 5000);
  const html = useMemo(
    () =>
      katex.renderToString(formula, {
        displayMode: true,
        throwOnError: false,
        trust: false,
        maxExpand: 300,
        maxSize: 12,
        output: "htmlAndMathml",
      }),
    [formula],
  );
  return (
    <figure className="equation">
      <div dangerouslySetInnerHTML={{ __html: html }} />
      {p.caption && <figcaption>{str(p.caption)}</figcaption>}
    </figure>
  );
}
function CodeBlock({ p }) {
  const [copied, set] = useState(false);
  const source = str(p.code);
  const picture = useMemo(
    () => svgCodePicture(source, p.language),
    [source, p.language],
  );
  if (picture) return <SvgCode picture={picture} source={source} />;
  return (
    <div className="code-block">
      <header>
        {str(p.language) || "代码"}
        <button
          type="button"
          title="复制代码"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(str(p.code));
              set(true);
              setTimeout(() => set(false), 1200);
            } catch {
              set(false);
            }
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </header>
      <pre>
        <code>{str(p.code)}</code>
      </pre>
    </div>
  );
}
function CardFrame({ p, kids, reset, canReset }) {
  const [expanded, set] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const key = (e) => {
      if (e.key === "Escape") set(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [expanded]);
  return (
    <div
      className={
        "widget-card tone-" +
        toneName(p.tone) +
        (p.variant === "tinted" ? " tinted-card" : "") +
        (expanded ? " expanded-card" : "")
      }
      style={expanded ? undefined : surface(p)}
    >
      <div className="widget-content" style={{ gap: surface(p).gap }}>
        {(p.title || p.subtitle) && (
          <header className="widget-head">
            {p.icon && <Glyph name={p.icon} size={18} />}
            <div>
              {p.title && <h2>{str(p.title)}</h2>}
              {p.subtitle && <small>{str(p.subtitle)}</small>}
            </div>
          </header>
        )}
        {kids}
      </div>
      <div className="widget-tools">
        {canReset && (
          <button
            type="button"
            className="icon-button"
            title="重置参数"
            aria-label="重置参数"
            onClick={reset}
          >
            <RotateCcw size={16} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={expanded ? "退出展开" : "展开卡片"}
          title={expanded ? "退出展开" : "展开卡片"}
          aria-pressed={expanded}
          onClick={() => set(!expanded)}
        >
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
      </div>
    </div>
  );
}
class WidgetBoundary extends React.Component {
  constructor(p) {
    super(p);
    this.state = { error: false };
  }
  static getDerivedStateFromError() {
    return { error: true };
  }
  componentDidUpdate(prev) {
    if (this.state.error && prev.version !== this.props.version)
      this.setState({ error: false });
  }
  render() {
    return this.state.error ? (
      <p className="widget-notice">这个组件的参数无法显示。</p>
    ) : (
      this.props.children
    );
  }
}
function resetKeys(n, defaults, writableKeys) {
  const keys = [];
  if (n.props?.bind) keys.push(n.props.bind);
  else if (!n.props?.on && !writableKeys) keys.push(n.id);
  if (n.type === "chart" && n.props?.layout === "explorer")
    keys.push(...Object.keys(chartDefaults(n.id, n.props, n.children)));
  if (n.type === "plot-surface") keys.push(n.props.xBind, n.props.yBind);
  function collectTargets(actions) {
    for (const action of Array.isArray(actions) ? actions : [actions]) {
      if (typeof action?.target === "string") keys.push(action.target);
      if (action?.op === "if") {
        collectTargets(action.then);
        collectTargets(action.else);
      }
    }
  }
  // A row editor can target the whole source array. Leave that reset to an explicit action.
  if (!n.keyChain?.length) collectTargets(n.props?.on?.change);
  return [...new Set(keys)].filter(
    (key) => Object.hasOwn(defaults, key) && (!writableKeys || writableKeys.has(key)),
  );
}
function hasDefault(n, defaults, writableKeys) {
  return (
    resetKeys(n, defaults, writableKeys).length > 0 ||
    n.children.some((c) => hasDefault(c, defaults, writableKeys))
  );
}
function Part({ n, ctx }) {
  if (n.props?.on?.change) return <ControlledPart n={n} ctx={ctx} />;
  return <PartView n={n} ctx={ctx} />;
}

function ControlledPart({ n, ctx }) {
  const [draft, setDraft] = useState(null);
  const value = draft && ctx.revision < draft.untilRevision ? draft.value : n.props.value;
  const change = (next) => {
    const untilRevision = ctx.dispatchAction(n, "change", next);
    if (untilRevision) setDraft({ untilRevision, value: next });
    return untilRevision;
  };
  return <PartView n={n} ctx={ctx} controlled={{ value, change }} />;
}

function TextField({ p, multiline, value, change }) {
  const composingRef = useRef(false);
  const lastComposition = useRef(null);
  const [draft, setDraft] = useState(null);
  const Field = multiline ? "textarea" : "input";
  return (
    <label className="input-control">
      <b>{str(p.label)}</b>
      <Field
        aria-label={str(p.label)}
        type={multiline ? undefined : "text"}
        disabled={p.disabled}
        required={p.required}
        aria-invalid={p.invalid || undefined}
        placeholder={str(p.placeholder)}
        rows={multiline ? limit(+p.rows || 3, 1, 12) : undefined}
        maxLength={multiline ? 3000 : undefined}
        style={multiline && p.autoResize ? {
          fieldSizing: "content",
          maxHeight: limit(+p.maxRows || 8, 2, 16) * 1.6 + 1 + "em",
        } : undefined}
        value={draft ?? value ?? ""}
        onCompositionStart={(e) => {
          composingRef.current = true;
          lastComposition.current = null;
          setDraft(e.target.value);
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          lastComposition.current = e.target.value;
          setDraft(null);
          change(e.target.value);
        }}
        onChange={(e) => {
          if (composingRef.current) setDraft(e.target.value);
          else {
            if (lastComposition.current !== e.target.value) change(e.target.value);
            lastComposition.current = null;
          }
        }}
      />
    </label>
  );
}

function Flashcard({ p, flipped, onFlip }) {
  const cardKey = String(p.front ?? "") + "\0" + String(p.back ?? "");
  const previous = useRef(cardKey);
  const showBack = previous.current === cardKey && flipped;
  useLayoutEffect(() => {
    if (previous.current === cardKey) return;
    previous.current = cardKey;
    if (flipped) onFlip(false);
  }, [cardKey, flipped, onFlip]);
  return (
    <button
      type="button"
      className={"flashcard " + (showBack ? "flipped" : "")}
      aria-pressed={showBack}
      disabled={p.disabled}
      onClick={() => onFlip(!showBack)}
    >
      <small>
        <FlipHorizontal2 size={15} />
        {showBack ? "答案" : "问题"}
      </small>
      <strong>{str(showBack ? p.back : p.front)}</strong>
      <span>点击翻面</span>
    </button>
  );
}

function PartView({ n, ctx, controlled }) {
  const p = n.props || {},
    t = canonical(n.type),
    children = n.children || [],
    get = (fallback) => controlled ? controlled.value ?? fallback : ctx.values[p.bind || n.id] ?? fallback,
    change = controlled?.change ?? ((v) => ctx.change({ [p.bind || n.id]: v }));
  if (["protocol", "state", "computed"].includes(t)) return null;
  const childCtx = t === "form" ? { ...ctx, formDisabled: !!p.disabled } : ctx;
  if (p.visible === false) return null;
  const kids = children.map((c) => (
    <WidgetBoundary key={c.id} version={c.props}>
      <Part n={c} ctx={childCtx} />
    </WidgetBoundary>
  ));
  if (t === "group") return <>{kids}</>;
  const renderChild = (c) => <Part key={c.id} n={c} ctx={ctx} />;
  if (["table-section", "table-row", "table-cell"].includes(t))
    return <SemanticTable n={n} renderChild={renderChild} />;
  let view;
  switch (t) {
    case "card":
      view = (
        <CardFrame
          p={p}
          kids={kids}
          reset={() => ctx.reset(n)}
          canReset={hasDefault(n, ctx.defaults, ctx.writableKeys)}
        />
      );
      break;
    case "section":
    case "stack":
      view = (
        <section
          className={"node-stack gap-" + (p.gap || "normal")}
          style={surface(p)}
        >
          {p.title && <h3>{str(p.title)}</h3>}
          {p.subtitle && <p>{str(p.subtitle)}</p>}
          {kids}
        </section>
      );
      break;
    case "grid":
      view = (
        <div
          className={"node-grid gap-" + (p.gap || "normal")}
          style={{
            ...surface(p),
            "--cols": Math.min(4, Math.max(1, Number(p.columns) || 2)),
          }}
        >
          {kids}
        </div>
      );
      break;
    case "row":
      view = (
        <div className="node-row" style={surface(p)}>
          {kids}
        </div>
      );
      break;
    case "tabs": {
      const active =
        children.find((c) => c.id === ctx.values[p.bind || n.id]) ||
        children[0];
      view = (
        <div className="node-tabs">
          <div className="tab-bar" role="tablist">
            {children.map((c, index) => (
              <button
                type="button"
                key={c.id}
                id={"tab-" + ctx.mid + "-" + c.id}
                role="tab"
                aria-controls={"panel-" + ctx.mid + "-" + c.id}
                aria-selected={active?.id === c.id}
                tabIndex={active?.id === c.id ? 0 : -1}
                onClick={() => ctx.change({ [p.bind || n.id]: c.id })}
                onKeyDown={(e) => {
                  const positions = {
                    ArrowRight: (index + 1) % children.length,
                    ArrowLeft: (index + children.length - 1) % children.length,
                    Home: 0,
                    End: children.length - 1,
                  };
                  if (!Object.hasOwn(positions, e.key)) return;
                  e.preventDefault();
                  const next = positions[e.key];
                  ctx.change({ [p.bind || n.id]: children[next].id });
                  e.currentTarget.parentElement.children[next].focus();
                }}
              >
                {str(c.props.label ?? c.props.title ?? c.id)}
              </button>
            ))}
          </div>
          {active && <Part key={active.id} n={active} ctx={ctx} />}
        </div>
      );
      break;
    }
    case "tab":
      view = (
        <div
          className="node-stack"
          role="tabpanel"
          id={"panel-" + ctx.mid + "-" + n.id}
          aria-labelledby={"tab-" + ctx.mid + "-" + n.id}
        >
          {kids}
        </div>
      );
      break;
    case "details":
      view = (
        <details
          className="node-details"
          open={!!get(p.open)}
          onToggle={(e) => {
            if (e.currentTarget.open !== !!get(p.open))
              change(e.currentTarget.open);
          }}
        >
          <summary>
            {str(p.title) || "展开说明"}
            <ChevronDown size={15} />
          </summary>
          <div className="node-stack">{kids}</div>
        </details>
      );
      break;
    case "heading":
      view =
        p.level === 3 ? (
          <h4 style={textStyle(p)}>
            {str(p.text)}
            {kids}
          </h4>
        ) : (
          <h3 style={textStyle(p)}>
            {str(p.text)}
            {kids}
          </h3>
        );
      break;
    case "text":
      view = (
        <div className="node-text" style={textStyle(p)}>
          {str(p.text)}
          {kids}
        </div>
      );
      break;
    case "markdown":
      view = <Markdown text={p.text} />;
      break;
    case "caption":
      view = (
        <small className="node-caption" style={textStyle(p, "caption")}>
          {str(p.text)}
          {kids}
        </small>
      );
      break;
    case "badge":
      view = (
        <span
          className={"node-badge tone-" + toneName(p.tone)}
          style={textStyle(p)}
        >
          {str(p.text)}
        </span>
      );
      break;
    case "divider":
      view = <hr />;
      break;
    case "callout":
      view = (
        <aside className={"callout tone-" + toneName(p.tone)}>
          <Info size={17} />
          <div>
            {p.title && <b>{str(p.title)}</b>}
            <p>{str(p.text)}</p>
          </div>
        </aside>
      );
      break;
    case "quote":
      view = (
        <blockquote>
          {str(p.text)}
          {p.by && <cite>{str(p.by)}</cite>}
        </blockquote>
      );
      break;
    case "list": {
      if (p.editable === true) {
        view = <EditableList p={p} value={get()} change={change} />;
        break;
      }
      const Tag = p.ordered ? "ol" : "ul";
      view = (
        <Tag
          className="node-list"
          style={{
            listStyleType: [
              "circle",
              "square",
              "disc",
              "decimal",
              "lower-alpha",
              "none",
            ].includes(p.marker)
              ? p.marker
              : undefined,
          }}
          start={p.ordered && p.start ? Number(p.start) : undefined}
        >
          {(Array.isArray(p.items) ? p.items : []).map((v, i) => (
            <li key={i}>{str(v)}</li>
          ))}
          {children.map((c) => (
            <li key={c.id}>{renderChild(c)}</li>
          ))}
        </Tag>
      );
      break;
    }
    case "countdown":
      view = <Countdown p={p} value={get()} change={change} />;
      break;
    case "steps":
    case "timeline":
      view = (
        <ol className={"steps " + t}>
          {(Array.isArray(p.items) ? p.items : []).map((v, i) => (
            <li key={i}>
              <i>{t === "steps" ? i + 1 : ""}</i>
              <div>
                {v.label && <small>{str(v.label)}</small>}
                <strong>{str(v.title)}</strong>
                <p>{str(v.text)}</p>
              </div>
            </li>
          ))}
        </ol>
      );
      break;
    case "chart":
      view = p.layout === "explorer" ? (
        <ChartExplorer n={n} ctx={ctx} />
      ) : (
        <SeriesChart p={p} children={children} />
      );
      break;
    case "chart-series":
      view = null;
      break;
    case "table":
      if (children.length) {
        const explicit = children.some((c) => c.type === "table-section");
        view = (
          <div className="table-wrap">
            <table>
              {explicit ? (
                children.map(renderChild)
              ) : (
                <tbody>{children.map(renderChild)}</tbody>
              )}
            </table>
          </div>
        );
        break;
      }
      view = (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {(Array.isArray(p.columns) ? p.columns : []).map((v, i) => (
                  <th key={i}>
                    <div className="cell-content">{str(v)}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(Array.isArray(p.rows) ? p.rows : []).map((r, i) => (
                <tr key={i}>
                  {(Array.isArray(r) ? r : []).map((v, j) => (
                    <td key={j}>
                      <div className="cell-content">{str(v)}</div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      break;
    case "stat":
      view = (
        <div className="stat">
          <small>{str(p.label)}</small>
          <strong>
            {str(p.value)} <em>{str(p.unit)}</em>
          </strong>
          {p.note && <span>{str(p.note)}</span>}
        </div>
      );
      break;
    case "progress": {
      const pct = Math.max(
        0,
        Math.min(100, (100 * (+p.value || 0)) / (p.max || 100)),
      );
      view = (
        <div className="bar-item">
          <div>
            <span>{str(p.label)}</span>
            <b>
              {str(p.value)}
              {str(p.unit)}
            </b>
          </div>
          <div className="track">
            <i style={{ width: pct + "%", background: toneColor(p.tone) }} />
          </div>
        </div>
      );
      break;
    }
    case "code":
      view = <CodeBlock p={p} />;
      break;
    case "math":
      view = <Equation p={p} />;
      break;
    case "slider": {
      const min = Number(p.min ?? 0),
        max = Number(p.max ?? 100),
        v = Number(get(p.default ?? min)),
        digits = Number.isInteger(p.digits)
          ? Math.max(0, Math.min(6, p.digits))
          : Math.min(4, String(p.step ?? 1).split(".")[1]?.length || 0);
      view = (
        <label className="range-control">
          {((p.label && p.showLabel !== false) || p.showValue !== false) && (
            <span className="range-label">
              {p.showLabel !== false && <b>{str(p.label)}</b>}
              {p.showValue !== false && (
                <output>
                  {v.toFixed(digits)}
                  {p.unit && <em> {str(p.unit)}</em>}
                </output>
              )}
            </span>
          )}
          <input
            type="range"
            disabled={p.disabled}
            required={p.required}
            aria-label={str(p.label) || "滑块"}
            min={min}
            max={max}
            value={v}
            step={p.step ?? 1}
            onChange={(e) => change(Number(e.target.value))}
          />
          {((Array.isArray(p.marks) && p.marks.length > 0) || p.marks === true) && (
            <span className="ref-range-marks">
              {(Array.isArray(p.marks)
                ? p.marks
                : [
                    { value: min, label: p.unit ? `${min} ${str(p.unit)}` : String(min) },
                    { value: max, label: p.unit ? `${max} ${str(p.unit)}` : String(max) },
                  ]
              )
                .slice(0, 18)
                .map((m, i) => {
                  const pct = limit(
                    ((Number(m?.value ?? m) - min) / (max - min || 1)) * 100,
                    0,
                    100,
                  );
                  return (
                    <small
                      key={i}
                      data-edge={pct <= 2 ? "start" : pct >= 98 ? "end" : undefined}
                      style={{ left: pct + "%" }}
                    >
                      {str(m?.label ?? m)}
                    </small>
                  );
                })}
            </span>
          )}
        </label>
      );
      break;
    }
    case "input":
    case "textarea":
      view = <TextField p={p} multiline={t === "textarea"} value={get(p.default)} change={change} />;
      break;
    case "number":
      view = (
        <label className="input-control">
          <b>{str(p.label)}</b>
          <input
            aria-label={str(p.label)}
            type="number"
            disabled={p.disabled}
            required={p.required}
            aria-invalid={p.invalid || undefined}
            placeholder={str(p.placeholder)}
            value={get(p.default ?? "")}
            min={p.min}
            max={p.max}
            step={p.step}
            onChange={(e) => {
              const v = e.target.value;
              change(v !== "" ? Number(v) : v);
            }}
          />
        </label>
      );
      break;
    case "select": {
      const options = opts(p);
      if (p.searchable || p.clearable) {
        view = (
          <ChoiceSearch
            p={p}
            choices={options}
            value={get(p.default ?? options[0]?.value ?? "")}
            change={change}
          />
        );
        break;
      }
      view = (
        <label className="input-control">
          <b>{str(p.label)}</b>
          <select
            disabled={p.disabled}
            required={p.required}
            value={str(get(p.default ?? options[0]?.value))}
            onChange={(e) =>
              change(
                options.find((o) => str(o.value) === e.target.value)?.value ??
                  e.target.value,
              )
            }
          >
            {options.map((v, i) => (
              <option value={str(v.value)} key={i}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
      );
      break;
    }
    case "segments":
    case "radio":
    case "radio-group": {
      const nested = t === "radio-group" && children.length;
      const options = nested
          ? children.map((c) => ({
              label: c.props.label,
              value: c.props.value ?? c.id,
              id: c.id,
            }))
          : opts(p),
        value = get(p.default ?? options[0]?.value);
      view = (
        <div className={t === "segments" ? "choice-row" : "radio-field"}>
          {p.label && <b className="field-title">{str(p.label)}</b>}
          <div
            className={t === "segments" ? "segment-group" : "radio-list"}
            role="radiogroup"
            aria-label={str(p.label) || "选项"}
          >
            {options.map((v, i) => (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={value === v.value}
                disabled={p.disabled}
                data-component={nested ? "radio" : undefined}
                data-node={nested ? v.id : undefined}
                onClick={() => change(v.value)}
              >
                {t !== "segments" && <i />}
                {v.label}
              </button>
            ))}
          </div>
        </div>
      );
      break;
    }
    case "toggle":
      view = (
        <button
          className="toggle-control"
          role="switch"
          type="button"
          disabled={p.disabled}
          aria-checked={!!get(false)}
          onClick={() => change(!get(false))}
        >
          {str(p.label)}
          <i>
            <span />
          </i>
        </button>
      );
      break;
    case "button": {
      const submit = p.submit === true;
      const sends = p.action === "send";
      view = (
        <button
          className="node-button"
          type={submit ? "submit" : "button"}
          data-turn={sends || submit || undefined}
          disabled={
            !!(p.disabled || p.loading || (submit && ctx.formDisabled) || ((sends || submit) && ctx.sending))
          }
          aria-busy={p.loading || undefined}
          onClick={
            submit
              ? undefined
              : () => {
                  if (p.on?.click) ctx.dispatchAction(n, "click");
                  else if (sends) ctx.issueTurn(n.id, undefined, n.keyChain);
                  else if (p.action === "set") change(p.value);
                  else ctx.reset();
                }
          }
        >
          {p.loading && <span className="ref-mini-spin" />}
          {p.icon && <Glyph name={p.icon} size={16} aria-hidden="true" />}
          {str(p.label) || (sends || submit ? "发送" : "重置")}
        </button>
      );
      break;
    }
    case "swatch":
      view = (
        <figure className="swatch">
          <div style={{ background: toneColor(p.color, "#808080") }} />
          <figcaption>
            <span>{str(p.label)}</span>
            <b>{str(p.detail)}</b>
          </figcaption>
        </figure>
      );
      break;
    case "plot":
      view = <Plot p={p} id={n.id} playing={ctx.playing} play={ctx.play} />;
      break;
    case "bars":
      view = <Bars p={p} />;
      break;
    case "donut":
      view = <Donut p={p} pie={n.type === "pie-chart"} />;
      break;
    case "vector":
      view = <Vector p={p} />;
      break;
    case "matrix":
      view = <Matrix p={p} />;
      break;
    case "quiz": {
      const selected = Number(get(-1)),
        answer = Number(p.answer);
      view = (
        <div className="quiz">
          <h3>
            <CircleHelp size={19} />
            {str(p.question)}
          </h3>
          {opts(p).map((v, i) => (
            <button
              type="button"
              className={
                selected === i ? (i === answer ? "correct" : "incorrect") : ""
              }
              key={i}
              onClick={() => change(i)}
            >
              <i>{String.fromCharCode(65 + i)}</i>
              {v.label}
              {selected === i && i === answer && <Check size={16} />}
            </button>
          ))}
          {selected >= 0 && (
            <p role="status">
              <b>{selected === answer ? "回答正确。" : "再想一想。"}</b>
              {str(p.explanation)}
            </p>
          )}
        </div>
      );
      break;
    }
    case "flashcard":
      view = <Flashcard p={p} flipped={!!get(p.flipped ?? false)} onFlip={change} />;
      break;
    default: {
      const props = {
        n,
        ctx,
        kids,
        renderChild,
        value: get(p.default),
        change,
      };
      if (t.startsWith("flight-")) view = <Flight {...props} />;
      else if (
        [
          "box",
          "grid-item",
          "flow-item",
          "stack-item",
          "label",
          "bold",
          "italic",
          "underline",
          "strikethrough",
          "excerpt",
          "list-item",
          "form",
          "pressable",
          "chip-input",
          "native-menu",
          "tooltip",
          "host-modal",
          "full-height-popover",
          "popover-trigger",
          "popover-content",
          "swipe-stack",
          "plot-surface",
          "plot-overlay",
          "plot-tooltip",
        ].includes(t)
      )
        view = <FragmentView {...props} />;
      else if (
        [
          "animate",
          "animate-group",
          "animate-item",
          "transition",
          "reveal",
          "loading",
          "loading-indicator",
          "loading-block",
          "pulse-indicator",
          "shimmer-text",
          "celebration",
          "lottie",
          "recording-waveform",
          "citation-pill",
          "favicon",
          "search-image",
          "carousel-media-item",
          "youtube",
          "legacy-map-thumbnail",
          "html-view",
          "read-only-html-view",
          "page-snapshot-prose",
          "page-editable-image",
          "learning-course-icon",
          "learning-course-reminder-time-picker",
          "automation-goal-card",
        ].includes(t)
      )
        view = <MotionMedia {...props} />;
      else if (t === "sandbox-app") {
        const bindKey = typeof p.bind === "string" ? p.bind : "";
        view = (
          <SandboxApp
            node={n}
            message={ctx.message}
            value={bindKey ? ctx.values[bindKey] : undefined}
            defaultValue={bindKey ? ctx.defaults[bindKey] : p.initialState}
            onChange={ctx.change}
          />
        );
      } else
        view = (
          <Extra
            n={t === n.type ? n : { ...n, type: t }}
            ctx={controlled ? {
              ...ctx,
              values: { ...ctx.values, [p.bind || n.id]: controlled.value },
              change: (patch) => change(patch[p.bind || n.id]),
            } : ctx}
            kids={kids}
            renderChild={(c) => <Part key={c.id} n={c} ctx={ctx} />}
          />
        );
    }
  }
  const Wrapper = [
    "bold",
    "italic",
    "underline",
    "strikethrough",
    "label",
    "popover-trigger",
  ].includes(t)
    ? "span"
    : "div";
  return view == null ? null : (
    <Wrapper
      className={"part part-" + t + (p.tone ? " tone-" + toneName(p.tone) : "")}
      data-variant={p.variant}
      data-pill={p.pill || undefined}
      data-theme={p.theme}
      data-size={p.size}
      data-background={p.background}
      data-border={p.border || undefined}
      data-placement={p.placement}
      data-dividers={p.dividers}
      data-sticky={p.stickyHeader || undefined}
      data-block={p.block || undefined}
      data-inline={p.inline || undefined}
      style={{
        "--span": p.span ? limit(p.span, 1, 4) : undefined,
        flex: p.grow ? "1 1 0%" : undefined,
      }}
      data-component={n.type}
      data-node={n.id}
    >
      {view}
    </Wrapper>
  );
}
export function RenderedUI({
  message,
  change,
  onWarnings,
  sendMessage,
  sending,
  notice,
}) {
  const [rendered, setRendered] = useState({
      roots: [],
      defaults: {},
      warnings: [],
    }),
    [broken, setBroken] = useState(false),
    [playing, play] = useState(null),
    [time, setTime] = useState(0);
  const nodes = useMemo(
    () =>
      message.preview?.node
        ? [...message.nodes, message.preview.node]
        : message.displayNodes ?? message.nodes,
    [message.nodes, message.displayNodes, message.preview?.node],
  );
  const toolBroker = useMemo(() => {
    const slots = new Set();
    const broker = createToolBroker({
      onChange(id, slot) {
        if (slot.status === "idle") slots.delete(id);
        else slots.add(id);
      },
      async fetcher(payload) {
        try {
          return await api("/api/tools/execute", "POST", payload);
        } catch (error) {
          if ([400, 403, 404].includes(error.status))
            return { status: "error", error: error.message };
          throw error;
        }
      },
    });
    return { ...broker, clearSlots(pendingOnly = false) {
      for (const id of slots)
        if (!pendingOnly || broker.getState(id).status === "loading") broker.reset(id);
    } };
  }, [message.id, message.revision]);
  useLayoutEffect(() => () => toolBroker.clearSlots(), [toolBroker]);
  const worker = useRef(null),
    pendingTurn = useRef(null),
    inFlight = useRef(false),
    pending = useRef(null),
    revision = useRef(0),
    latestAppliedRev = useRef(0),
    warningRef = useRef(onWarnings);
  warningRef.current = onWarnings;
  const [stateVersion, setStateVersion] = useState(0);
  const callbacks = useRef({});
  const editVersion = useRef(0);
  const scheduler = useMemo(() => createLifecycleScheduler({
    onPersist: patch => callbacks.current.change(patch),
    onChange: () => {
      ++revision.current;
      setStateVersion(v => v + 1);
    },
    onDiagnostic: text => callbacks.current.notice(text),
    onHostOps: (ops, guards) => runHostOps(ops, { ...callbacks.current, ...guards }),
  }), []);
  useLayoutEffect(() => {
    callbacks.current = { change, notice, toolBroker, sendMessage };
  });
  useLayoutEffect(() => {
    document.addEventListener("visibilitychange", scheduler.visibilityChanged);
    return () => {
      document.removeEventListener("visibilitychange", scheduler.visibilityChanged);
      scheduler.dispose();
    };
  }, [scheduler]);
  useLayoutEffect(() => {
    scheduler.update({
      id: message.id, revision: message.revision, status: message.status, nodes,
      state: { ...message.state, ...outstanding(message.id, message.revision) },
    });
  }, [scheduler, message.id, message.revision, message.status, nodes, message.state]);
  const effectiveValues = () => ({ ...rendered.defaults, ...scheduler.getEffectiveState() });
  const values = effectiveValues();
  useLayoutEffect(() => {
    let engine;
    const fail = () => {
      pendingTurn.current = null;
      setBroken(true);
      warningRef.current?.(["界面运行器不可用，已显示文字版"]);
    };
    try {
      engine = new Worker("/assets/runtime.js");
    } catch {
      fail();
      return;
    }
    worker.current = engine;
    engine.onmessage = (e) => {
      if (e.data.kind === "turn") {
        const action = pendingTurn.current;
        pendingTurn.current = null;
        if (!action) return;
        if (e.data.error) action.notice(e.data.error);
        else action.sendMessage(e.data.text);
        return;
      }
      if (pending.current) {
        engine.postMessage(pending.current);
        pending.current = null;
        return;
      } else {
        inFlight.current = false;
      }
      if (e.data.revision < revision.current || e.data.revision < latestAppliedRev.current) return;
      latestAppliedRev.current = e.data.revision;
      setRendered(e.data);
      warningRef.current?.(e.data.warnings, e.data.diagnostics);
    };
    engine.onerror = fail;
    return () => {
      engine.terminate();
      worker.current = null;
      pending.current = null;
      pendingTurn.current = null;
      inFlight.current = false;
    };
  }, []);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      if (!document.hidden)
        setTime((t) => t + Math.min((now - last) / 1000, 0.16));
      last = now;
    }, 65);
    return () => clearInterval(timer);
  }, [playing]);
  useLayoutEffect(() => {
    if (!worker.current) return;
    const job = {
      nodes,
      state: scheduler.getEffectiveState(),
      time,
      playing,
      settled: message.status !== "streaming",
      revision: ++revision.current,
    };
    if (inFlight.current) pending.current = job;
    else {
      inFlight.current = true;
      worker.current.postMessage(job);
    }
  }, [nodes, message.id, message.status, message.state, message.revision, time, playing, scheduler, stateVersion]);
  if (broken || (!rendered.roots.length && rendered.warnings.length))
    return (
      <section className="reading-panel">
        <small>文字版</small>
        <Markdown
          text={message.fallback || message.text || "正在接收界面说明…"}
        />
      </section>
    );
  function commit(patch) {
    ++editVersion.current;
    toolBroker.clearSlots(true);
    scheduler.applyUserPatch(patch);
  }
  function dispatchAction(node, event, value, meta = {}) {
    const res = executeAction({
      nodes: message.displayNodes ?? message.nodes,
      state: effectiveValues(),
      instanceId: node.id,
      templateId: node.templateId || node.id,
      submitterId: meta.submitterId || "",
      keyChain: node.keyChain || [],
      event, value, time,
    });
    if (!res.ok) {
      notice(res.error);
      return false;
    }
    const changed = Object.keys(res.patch).length > 0;
    if (changed) commit(res.patch);
    else scheduler.activateTimers();
    const gen = scheduler.mountGeneration, edit = editVersion.current;
    void runHostOps(res.hostOps, {
      notice, sendMessage, toolBroker, commitState: scheduler.applyHostPatch,
      isStale: () => scheduler.isStale(gen) || edit !== editVersion.current,
      clipboard: navigator.clipboard,
      openWindow: (...args) => window.open(...args),
    });
    return changed ? revision.current : null;
  }
  function issueTurn(sourceId, submitterId, keyChain = []) {
    if (sending || pendingTurn.current || !worker.current) return;
    pendingTurn.current = { sendMessage, notice };
    worker.current.postMessage({
      kind: "issueTurn",
      sourceId,
      submitterId,
      keyChain,
      nodes: message.displayNodes ?? message.nodes,
      state: effectiveValues(),
      time,
    });
  }
  const writableSet =
    rendered.version === 2 &&
    Array.isArray(rendered.persistableKeys || rendered.writableKeys)
      ? new Set(rendered.persistableKeys || rendered.writableKeys)
      : null;
  const reset = (root) => {
    scheduler.reset();
    toolBroker.clearSlots();
    setStateVersion(v => v + 1);
    play(null);
    setTime(0);
    if (!root) {
      const next = {};
      for (const [key, val] of Object.entries(rendered.defaults)) {
        if (!writableSet || writableSet.has(key)) next[key] = val;
      }
      if (Object.keys(next).length) scheduler.applyHostPatch(next);
      return;
    }
    const selected = {};
    function collect(n) {
      for (const key of resetKeys(n, rendered.defaults, writableSet))
        selected[key] = rendered.defaults[key];
      n.children.forEach(collect);
    }
    collect(root);
    if (Object.keys(selected).length) scheduler.applyHostPatch(selected);
  };
  const ctx = {
    mid: message.id,
    message,
    values,
    defaults: rendered.defaults,
    writableKeys: writableSet,
    revision: rendered.revision,
    dispatchAction,
    change: commit,
    issueTurn,
    sending,
    reset,
    playing,
    play,
  };
  return (
    <div
      className="generated"
      data-ui-response
      data-settled={rendered.settled || undefined}
      data-streaming={message.status === "streaming" || undefined}
    >
      {rendered.roots.map((n) => (
        <WidgetBoundary key={n.id} version={n.props}>
          <Part n={n} ctx={ctx} />
        </WidgetBoundary>
      ))}
    </div>
  );
}
