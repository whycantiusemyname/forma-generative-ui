import React, { useEffect, useId, useRef, useState } from "react";
import {
  X,
  ChevronDown,
  ArrowLeft,
  ArrowRight,
  Plus,
  Check,
  HelpCircle,
} from "lucide-react";
import { label, limit, options, surface, textStyle } from "./variants";
export function Dialog({
  label: trigger,
  title,
  children,
  sheet = false,
  disabled = false,
}) {
  const ref = useRef(),
    id = useId();
  const close = () => ref.current?.close();
  return (
    <>
      <button
        type="button"
        className="ref-action"
        disabled={disabled}
        onClick={() => ref.current?.showModal()}
      >
        {trigger || title || "展开"}
      </button>
      <dialog
        className={"ref-dialog" + (sheet ? " ref-sheet" : "")}
        ref={ref}
        aria-labelledby={id}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div>
          <header>
            <h3 id={id}>{title || trigger}</h3>
            <button type="button" aria-label="关闭弹层" onClick={close}>
              <X size={18} />
            </button>
          </header>
          <section>{children}</section>
        </div>
      </dialog>
    </>
  );
}
export function ChipInput({ p, value, change }) {
  const [draft, set] = useState(""),
    tags = Array.isArray(value) ? value : [];
  const add = () => {
    const t = draft.trim().slice(0, 80);
    if (t && !tags.includes(t) && tags.length < 32) change([...tags, t]);
    set("");
  };
  return (
    <div className="ref-field">
      <b>{label(p.label)}</b>
      <div className="ref-chips">
        {tags.map((t, i) => (
          <button
            type="button"
            key={i}
            disabled={p.disabled}
            aria-label={"移除 " + t}
            onClick={() => change(tags.filter((_, j) => i !== j))}
          >
            {t}
            <X size={12} />
          </button>
        ))}
        <input
          aria-label={p.label || "添加标签"}
          disabled={p.disabled}
          value={draft}
          placeholder={p.placeholder || "输入后按回车"}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (
              (e.key === "Enter" && !e.nativeEvent.isComposing) ||
              e.key === ","
            ) {
              e.preventDefault();
              add();
            } else if (e.key === "Backspace" && !draft && tags.length)
              change(tags.slice(0, -1));
          }}
        />
        <button
          type="button"
          aria-label="添加标签"
          disabled={!draft.trim() || p.disabled}
          onClick={add}
        >
          <Plus size={15} />
        </button>
      </div>
    </div>
  );
}
export function Menu({ p, value, change }) {
  const [open, set] = useState(false),
    root = useRef(),
    trigger = useRef(),
    items = options(p.options);
  useEffect(() => {
    if (!open) return;
    function outside(e) {
      if (!root.current?.contains(e.target)) set(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="ref-menu"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) set(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          set(false);
          trigger.current?.focus();
        }
        if (open && ["ArrowDown", "ArrowUp"].includes(e.key)) {
          e.preventDefault();
          const buttons = [
            ...root.current.querySelectorAll("[role=menuitemradio]"),
          ];
          if (buttons.length)
            buttons[
              (buttons.indexOf(document.activeElement) +
                (e.key === "ArrowDown" ? 1 : buttons.length - 1) +
                buttons.length) %
                buttons.length
            ].focus();
        }
      }}
    >
      <button
        className="ref-action"
        type="button"
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={p.disabled}
        onClick={() => set(!open)}
      >
        {p.label || "选项"}{" "}
        <span>{items.find((i) => i.value === value)?.label}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div role="menu">
          {items.map((o, i) => (
            <button
              type="button"
              key={i}
              role="menuitemradio"
              aria-checked={value === o.value}
              onClick={() => {
                change(o.value);
                set(false);
                trigger.current?.focus();
              }}
            >
              {o.label}
              {o.value === value && <Check size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export function Tooltip({ p, kids }) {
  const id = useId(),
    [open, set] = useState(false);
  return (
    <span
      className="ref-tooltip"
      onPointerEnter={() => set(true)}
      onPointerLeave={() => set(false)}
      onFocus={() => set(true)}
      onBlur={() => set(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") set(false);
      }}
    >
      <button
        type="button"
        aria-describedby={open ? id : undefined}
        onClick={() => set(true)}
      >
        <HelpCircle size={15} />
        {p.label || "提示"}
      </button>
      {open && (
        <span role="tooltip" id={id}>
          {p.content || p.text || kids}
        </span>
      )}
    </span>
  );
}
export function Deck({ n, renderChild, value, change }) {
  const start = useRef(null),
    list = n.children || [],
    i = limit(value, 0, Math.max(0, list.length - 1)),
    move = (d) => change(limit(i + d, 0, list.length - 1));
  if (!list.length) return null;
  return (
    <section
      className="ref-deck"
      tabIndex={0}
      aria-label={n.props.label || "卡片堆"}
      onKeyDown={(e) => {
        if (
          e.target !== e.currentTarget ||
          !["ArrowLeft", "ArrowRight"].includes(e.key)
        )
          return;
        e.preventDefault();
        move(e.key === "ArrowRight" ? 1 : -1);
      }}
      onTouchStart={(e) => {
        start.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        const d = e.changedTouches[0].clientX - start.current;
        if (Math.abs(d) > 40) move(d < 0 ? 1 : -1);
      }}
    >
      <div className="ref-deck-card" key={list[i].id}>
        {renderChild(list[i])}
      </div>
      <footer>
        <button
          type="button"
          disabled={!i}
          aria-label="上一张卡片"
          onClick={() => move(-1)}
        >
          <ArrowLeft size={16} />
        </button>
        <span>
          {i + 1} / {list.length}
        </span>
        <button
          type="button"
          disabled={i === list.length - 1}
          aria-label="下一张卡片"
          onClick={() => move(1)}
        >
          <ArrowRight size={16} />
        </button>
      </footer>
    </section>
  );
}
function PlotSurface({ p, value, change, ctx, children }) {
  const [last, setLast] = useState(null);
  const enabled = !!(p.on?.change || p.bind || p.xBind || p.yBind) && !p.disabled;
  const bound = p.bind ? ctx.values[p.bind] : undefined;
  const x = value?.x ?? (p.xBind && ctx.values[p.xBind]) ?? bound?.x ?? last?.x ?? 50;
  const y = value?.y ?? (p.yBind && ctx.values[p.yBind]) ?? bound?.y ?? last?.y ?? 50;
  const valid = Number.isFinite(x) && Number.isFinite(y);
  const pct = n => Number(Math.min(100, Math.max(0, n)).toFixed(1));
  function select(x, y) {
    const point = { x: pct(x), y: pct(y) };
    if (p.on?.change) {
      if (change(point) === false) return;
    } else {
      const patch = {};
      if (p.bind) patch[p.bind] = point;
      if (p.xBind) patch[p.xBind] = point.x;
      if (p.yBind) patch[p.yBind] = point.y;
      ctx.change(patch);
    }
    setLast(point);
  }
  function pointer(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width && rect.height)
      select(100 * (e.clientX - rect.left) / rect.width, 100 * (e.clientY - rect.top) / rect.height);
  }
  return (
    <figure className="ref-plot-surface">
      <figcaption>{p.title}</figcaption>
      <div tabIndex={0} aria-label={p.title || "绘图区"}
        role={enabled ? "slider" : undefined}
        aria-valuenow={enabled && valid ? x : undefined}
        aria-valuetext={enabled && valid ? `横坐标 ${x}%，纵坐标 ${y}%` : undefined}
        style={enabled ? { minHeight: 80, touchAction: "none", cursor: "crosshair" } : undefined}
        onPointerDown={e => {
          if (!enabled || e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointer(e);
        }}
        onPointerMove={e => {
          if (enabled && (e.buttons & 1) && e.currentTarget.hasPointerCapture(e.pointerId)) pointer(e);
        }}
        onKeyDown={e => {
          if (!enabled || e.target !== e.currentTarget) return;
          const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
          if (!Array.isArray(delta)) return;
          e.preventDefault();
          const step = e.shiftKey ? 10 : 2;
          select((valid ? x : 50) + delta[0] * step, (valid ? y : 50) + delta[1] * step);
        }}>
        {children}
        {enabled && valid && <span aria-hidden="true" style={{
          position: "absolute", left: pct(x) + "%", top: pct(y) + "%",
          transform: "translate(-50%, -50%)", pointerEvents: "none",
          color: "#222", background: "white", borderRadius: "50%", lineHeight: 1,
        }}>⊕</span>}
      </div>
    </figure>
  );
}

function hasSubmitButton(node) {
  return node.children.some(
    (child) =>
      (child.type === "button" && child.props.submit === true) ||
      (child.type !== "form" && hasSubmitButton(child)),
  );
}

export function FragmentView({ n, kids, value, change, renderChild, ctx }) {
  const p = n.props,
    t = n.type;
  switch (t) {
    case "box":
      return (
        <div
          className={
            "ref-box ref-dir-" + (p.direction === "row" ? "row" : "col")
          }
          style={surface(p)}
        >
          {kids}
        </div>
      );
    case "flow-item":
    case "grid-item":
    case "stack-item":
      return (
        <div style={surface(p)}>
          {p.label && <b>{p.label}</b>}
          {kids}
        </div>
      );
    case "bold":
    case "italic":
    case "strikethrough":
    case "underline":
    case "label": {
      const Tag = {
        bold: "strong",
        italic: "em",
        strikethrough: "s",
        underline: "u",
        label: "span",
      }[t];
      return (
        <Tag style={textStyle(p)}>
          {label(p.text)}
          {kids}
        </Tag>
      );
    }
    case "excerpt":
      return (
        <blockquote className="ref-excerpt">
          {p.title && <strong>{p.title}</strong>}
          <p>{label(p.text)}</p>
          {kids}
          {p.by && <cite>{p.by}</cite>}
        </blockquote>
      );
    case "list-item":
      return (
        <div className="ref-list-item">
          <b>{p.label ?? p.text}</b>
          {p.description && <p>{p.description}</p>}
          {kids}
        </div>
      );
    case "form": {
      const action = p.on?.submit;
      const sends = p.action === "send" || !!action;
      const disabled = p.disabled || (sends && ctx.sending);
      return (
        <form
          className="ref-form"
          data-send-form={sends || undefined}
          style={sends ? surface(p) : undefined}
          onSubmit={(e) => {
            e.preventDefault();
            const button = e.nativeEvent.submitter;
            if (disabled || button?.disabled) return;
            const submitterId = button?.closest('[data-component="button"]')?.dataset.node;
            if (action) ctx.dispatchAction(n, "submit", undefined, { submitterId });
            else if (sends) {
              ctx.issueTurn(
                n.id,
                submitterId,
                n.keyChain || [],
              );
            } else {
              change(true);
            }
          }}
          onChange={() => {
            if (!sends && value) change(false);
          }}
        >
          {kids}
          {!hasSubmitButton(n) && (
            <button
              type="submit"
              className={sends ? "node-button" : "ref-action"}
              disabled={disabled}
            >
              {p.label || (sends ? "发送" : "保存")}
            </button>
          )}
          {!sends && value && <output>已保存</output>}
        </form>
      );
    }
    case "pressable":
      return (
        <div className="ref-pressable">
          <button
            type="button"
            className="ref-action"
            disabled={p.disabled}
            aria-pressed={p.value === undefined ? !!value : value === p.value}
            onClick={() => change(p.value ?? !value)}
          >
            {p.label || "选择"}
          </button>
          {kids}
        </div>
      );
    case "chip-input":
      return <ChipInput p={p} value={value} change={change} />;
    case "native-menu":
      return <Menu p={p} value={value} change={change} />;
    case "tooltip":
      return <Tooltip p={p} kids={kids} />;
    case "host-modal":
    case "full-height-popover":
      return (
        <Dialog
          label={p.label}
          title={p.title}
          disabled={p.disabled}
          sheet={t === "full-height-popover"}
        >
          {p.text && <p>{p.text}</p>}
          {kids}
        </Dialog>
      );
    case "popover-trigger":
      return <span>{p.label || p.text || kids}</span>;
    case "popover-content":
      return (
        <div>
          {p.text && <p>{p.text}</p>}
          {kids}
        </div>
      );
    case "swipe-stack":
      return (
        <Deck n={n} renderChild={renderChild} value={value} change={change} />
      );
    case "plot-surface":
      return <PlotSurface p={p} value={value} change={change} ctx={ctx}>{kids}</PlotSurface>;
    case "plot-overlay":
    case "plot-tooltip":
      return (
        <span
          className={"ref-plot-note " + t}
          style={{
            left: limit(p.x, 0, 100, 50) + "%",
            top: limit(p.y, 0, 100, 50) + "%",
          }}
        >
          {p.label || p.text}
          {kids}
        </span>
      );
    default:
      return null;
  }
}

export function ChoiceSearch({ p, choices, value, change, compact = false }) {
  const [query, setQuery] = useState(""),
    [open, setOpen] = useState(false),
    [active, setActive] = useState(0),
    id = useId(),
    input = useRef();
  const text = (o) => [o.label, o.detail].filter(Boolean).join(" ");
  const found = choices
    .filter((o) => text(o).toLowerCase().includes(query.trim().toLowerCase()))
    .slice(0, 100);
  const current = choices.find((o) => o.value === value);
  const pick = (o) => {
    if (o) {
      change(o.value);
      setOpen(false);
      setQuery("");
    }
  };
  return (
    <div
      className={"ref-airport " + (compact ? "compact" : "")}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <label>
        <span>{p.label}</span>
        <input
          ref={input}
          role="combobox"
          aria-controls={id}
          aria-expanded={open}
          aria-autocomplete="list"
          disabled={p.disabled}
          aria-activedescendant={
            open && found[active] ? id + "-" + active : undefined
          }
          value={open ? query : current ? text(current) : label(value)}
          placeholder={p.placeholder || "搜索选项"}
          onFocus={() => {
            setQuery("");
            setOpen(true);
            setActive(0);
          }}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              setActive((i) =>
                limit(
                  i + (e.key === "ArrowDown" ? 1 : -1),
                  0,
                  Math.max(0, found.length - 1),
                ),
              );
            }
            if (e.key === "Enter" && open && !e.nativeEvent.isComposing) {
              e.preventDefault();
              pick(found[active]);
            }
          }}
        />
      </label>
      {p.clearable && value !== "" && value != null && !p.disabled && (
        <button
          type="button"
          className="ref-clear"
          aria-label={"清除" + p.label}
          onClick={() => {
            change("");
            setQuery("");
            input.current?.focus();
          }}
        >
          <X size={13} />
        </button>
      )}
      {open && (
        <div role="listbox" id={id}>
          {found.length ? (
            found.map((o, i) => (
              <button
                type="button"
                id={id + "-" + i}
                key={i}
                role="option"
                aria-selected={o.value === value}
                data-active={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o)}
              >
                <span>{o.label}</span>
                {o.detail && <b>{o.detail}</b>}
              </button>
            ))
          ) : (
            <small>没有匹配的选项</small>
          )}
        </div>
      )}
    </div>
  );
}
