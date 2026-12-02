import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  CircleDashed,
  Folder,
  Globe,
  MessageCircle,
  PanelLeftOpen,
  Paperclip,
  Sparkles,
  Square,
  Sunrise,
  X,
} from "lucide-react";

export function Icon({ name, size = 20, width = size, height = size }) {
  return (
    <svg aria-hidden="true" width={width} height={height}>
      <use href={"/assets/chat-icons.svg#" + name} />
    </svg>
  );
}
function Tool({
  label,
  icon,
  onClick,
  children,
  className = "",
  size = 20,
  disabled = false,
  title,
  ...rest
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title || label}
      className={"chat-tool " + className}
      disabled={disabled}
      onClick={onClick}
      {...rest}
    >
      {children || <Icon name={icon} size={size} />}
    </button>
  );
}
function Menu({
  label,
  icon,
  children,
  items,
  align = "end",
  className = "",
  title,
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef(null),
    panel = useRef(null);
  useEffect(() => {
    if (!open) return;
    const el = panel.current;
    el.showPopover();
    const position = () => {
      const r = anchor.current.getBoundingClientRect(),
        p = el.getBoundingClientRect();
      const x = align === "start" ? r.left : r.right - p.width;
      el.style.left = Math.max(8, Math.min(innerWidth - p.width - 8, x)) + "px";
      el.style.top =
        (r.bottom + 6 + p.height <= innerHeight - 8
          ? r.bottom + 6
          : Math.max(8, r.top - p.height - 6)) + "px";
    };
    position();
    const sync = (e) => {
      if (e.newState === "closed") setOpen(false);
    };
    el.addEventListener("toggle", sync);
    window.addEventListener("resize", position);
    return () => {
      el.removeEventListener("toggle", sync);
      window.removeEventListener("resize", position);
    };
  }, [open, align]);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className={"chat-tool " + className}
        aria-label={label}
        aria-expanded={open}
        title={title || label}
        onClick={() => setOpen(!open)}
      >
        {children || <Icon name={icon} />}
      </button>
      {open && (
        <div ref={panel} popover="auto" className="chat-pop" aria-label={label}>
          {items.map(([name, action, checked]) =>
            action ? (
              <button
                key={name}
                type="button"
                onClick={() => {
                  panel.current.hidePopover();
                  anchor.current?.focus();
                  action();
                }}
              >
                {name}
                {checked && <Check size={15} />}
              </button>
            ) : (
              <p key={name}>{name}</p>
            ),
          )}
        </div>
      )}
    </>
  );
}
function Section({ name, children }) {
  const [expanded, setExpanded] = useState(true);
  return (
    <section className="side-group">
      <button
        className="group-label"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {name}
        <ChevronDown size={13} />
      </button>
      {expanded && children}
    </section>
  );
}
export function Navigation({
  chats,
  examples,
  route,
  go,
  openExample,
  close,
  search,
  inspector,
  pins,
  configured,
  model,
}) {
  const [folder, setFolder] = useState(null);
  const [sideWidth, setSideWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("forma.sidebarWidth"));
      if (saved >= 208 && saved <= 520) return saved;
    } catch {}
    return 351;
  });
  const drag = useRef(null);
  const clampWidth = (value) =>
    Math.round(Math.max(208, Math.min(value, 520, innerWidth - 390)));
  function saveWidth(value) {
    setSideWidth(value);
    try {
      localStorage.setItem("forma.sidebarWidth", String(value));
    } catch {}
  }
  const groups = {
    信号与图像: ["wave", "gray", "kernel"],
    数学与几何: ["bell", "bezier"],
    数据与比较: ["budget", "contrast"],
    学习与练习: ["review"],
    组件与排版: ["catalog", "styles"],
  };
  const localItems = [
    ["示例库", () => go("gallery")],
    ["样式图鉴", () => openExample("styles")],
    ["运行检查器", inspector],
  ];
  const row = (c) => (
    <button
      type="button"
      key={c.id}
      title={c.title}
      onClick={() => go(c.id)}
      className={"history-row " + (route === c.id ? "is-current" : "")}
    >
      {c.title}
    </button>
  );
  return (
    <>
      <nav className="chat-rail" aria-label="App navigation">
        <Tool
          icon="home"
          className="rail-home"
          label="Home"
          onClick={() => go("new")}
        />
        <Tool
          icon="space"
          label="示例库"
          title="示例库"
          onClick={() => go("gallery")}
        />
        <Tool
          icon="scheduled"
          label="Scheduled"
          disabled
          title="Scheduled · 本机未接入"
        />
        <Tool icon="plugins" label="检查器" onClick={inspector} />
        <Menu icon="more" label="Explore" items={localItems} align="start" />
        <hr />
        <Tool
          icon="sites"
          label="样式图鉴"
          onClick={() => openExample("styles")}
        />
        <Tool label="Daybreak" disabled title="Daybreak · 本机未接入">
          <Sunrise size={20} />
        </Tool>
        <div className="rail-bottom">
          <Tool label="Usage" title="查看模型用量" onClick={inspector}>
            <span className="usage-ring" />
          </Tool>
          <Menu
            label="本机工作区"
            align="start"
            items={[
              [
                configured
                  ? "本机 Demo · API 已配置"
                  : "本机 Demo · API 未配置",
              ],
              [model],
              ...localItems,
            ]}
          >
            <span className="local-avatar">L</span>
          </Menu>
        </div>
      </nav>
      <aside
        className="sidebar chat-sidebar"
        aria-label="对话侧栏"
        style={{ "--sidebar-size": sideWidth + "px" }}
      >
        <div className="side-head">
          <button
            className="wordmark"
            title="Home"
            aria-label="Home"
            onClick={() => go("new")}
          >
            <Icon name="wordmark" width={80.61} height={14} />
          </button>
          <Tool label="搜索对话" icon="search" onClick={search} />
          <Tool label="收起侧栏" icon="sidebar" onClick={close} />
        </div>
        <div className="side-shortcuts">
          <button
            aria-label="新建对话"
            title="New chat · ⌥ N"
            onClick={() => go("new")}
          >
            <Icon name="new" />
            New chat
          </button>
          <button aria-label="Dot" title="Dot · 本机未接入" disabled>
            <Icon name="dot" />
            Dot
          </button>
        </div>
        <div className="side-scroll">
          {!!pins.length && (
            <Section name="Pinned">
              {chats.filter((c) => pins.includes(c.id)).map(row)}
            </Section>
          )}
          <Section name="Projects">
            {Object.keys(groups).map((name) => (
              <div className="side-folder" key={name}>
                <button
                  aria-expanded={folder === name}
                  onClick={() => setFolder(folder === name ? null : name)}
                >
                  <Folder size={18} />
                  {name}
                </button>
                {folder === name && (
                  <div>
                    {examples
                      .filter((e) => groups[name].includes(e.key))
                      .map((e) => (
                        <button key={e.key} onClick={() => openExample(e.key)}>
                          {e.title}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            ))}
          </Section>
          <Section name="Recents">
            {chats.filter((c) => !pins.includes(c.id)).map(row)}
          </Section>
        </div>
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整侧栏宽度"
          aria-valuemin={208}
          aria-valuemax={520}
          aria-valuenow={sideWidth}
          className="side-resizer"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            drag.current = { x: e.clientX, width: sideWidth };
            e.currentTarget.setPointerCapture(e.pointerId);
            e.preventDefault();
          }}
          onPointerMove={(e) => {
            if (drag.current)
              setSideWidth(
                clampWidth(drag.current.width + e.clientX - drag.current.x),
              );
          }}
          onPointerUp={(e) => {
            if (drag.current) {
              saveWidth(
                clampWidth(drag.current.width + e.clientX - drag.current.x),
              );
              drag.current = null;
            }
          }}
          onPointerCancel={() => {
            if (drag.current) setSideWidth(drag.current.width);
            drag.current = null;
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              saveWidth(
                clampWidth(sideWidth + (e.key === "ArrowRight" ? 8 : -8)),
              );
            }
          }}
          onDoubleClick={() => saveWidth(351)}
        />
      </aside>
    </>
  );
}
export function Header({
  title,
  isNew,
  isGallery,
  collapsed,
  expand,
  openNav,
  go,
  inspect,
  share,
  pinned,
  togglePin,
  mode,
  setMode,
}) {
  return (
    <header className="chat-head">
      <div className="chat-head-left">
        <Tool
          label="打开导航"
          className="mobile-nav"
          icon="sidebar"
          onClick={openNav}
        />
        {collapsed && (
          <Tool label="展开侧栏" className="desktop-expand" onClick={expand}>
            <PanelLeftOpen size={20} />
          </Tool>
        )}
        {!isNew && (
          <Tool
            label="新对话"
            className="mobile-nav"
            icon="new"
            onClick={() => go("new")}
          />
        )}
        {!isNew && <span className="thread-title">{title}</span>}
      </div>
      {isNew && (
        <div className="home-modes" aria-label="Composer mode">
          {["Chat", "Work"].map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {m === "Chat" ? (
                <MessageCircle size={16} />
              ) : (
                <BriefcaseBusiness size={16} />
              )}{" "}
              {m}
            </button>
          ))}
        </div>
      )}
      <div className="head-actions">
        {isNew ? (
          <Tool
            label="Temporary chat"
            disabled
            title="Temporary chat · 本机对话保存在此设备"
          >
            <CircleDashed size={20} />
          </Tool>
        ) : (
          <>
            <Menu
              label="对话操作"
              icon="more"
              items={[
                [pinned ? "取消置顶" : "置顶对话", !isGallery && togglePin],
                ["运行检查器", inspect],
                ["示例库", () => go("gallery")],
              ].filter(([, fn]) => fn)}
            />
            {!isGallery && (
              <Tool label="复制本机对话链接" icon="share" onClick={share} />
            )}
          </>
        )}
      </div>
    </header>
  );
}
export function Timestamp({ seconds }) {
  const d = new Date(seconds * 1000);
  if (!Number.isFinite(+d)) return null;
  const date =
    d.toDateString() === new Date().toDateString()
      ? "Today"
      : d.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          ...(d.getFullYear() !== new Date().getFullYear()
            ? { year: "numeric" }
            : {}),
        });
  return (
    <time className="chat-time" dateTime={d.toISOString()}>
      <b>{date}</b>{" "}
      {d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
    </time>
  );
}
export function UserTurn({ m, copy, share, quote }) {
  return (
    <div className="chat-user">
      <div className="user-bubble">{m.text}</div>
      <div className="user-actions">
        <Tool label="复制消息" icon="copy" onClick={() => copy(m.text)} />
        <Tool label="复制本机对话链接" icon="share" onClick={share} />
        <Tool
          label="载入输入框编辑"
          icon="edit"
          onClick={() => quote(m.text)}
        />
      </div>
    </div>
  );
}
export function AnswerTools({
  m,
  copy,
  share,
  inspect,
  readText,
  reading,
  toggleReading,
  notice,
}) {
  const speak = () => {
    if (!window.speechSynthesis) return notice("此浏览器不支持朗读");
    if (speechSynthesis.speaking) {
      speechSynthesis.cancel();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(readText);
    utterance.lang = /[\u3400-\u9fff]/.test(readText) ? "zh-CN" : "en-US";
    speechSynthesis.speak(utterance);
  };
  return (
    <div className="chat-answer-actions">
      <Tool label="复制回答" icon="copy" onClick={() => copy(readText)} />
      <Tool label="朗读回答" icon="aloud" onClick={speak} />
      <Tool label="复制此回答的本机链接" icon="share" onClick={share} />
      <Menu
        label="回答操作"
        icon="more"
        align="start"
        items={[
          [reading ? "交互视图" : "文字版", m.fallback && toggleReading],
          ["检查器", inspect],
        ].filter(([, fn]) => fn)}
      />
    </div>
  );
}
const prompts = {
  Chat: [
    "做一个灰度滑块，拖动时同时更新灰色色块与十六进制值。",
    "白光是怎样混成的？用三个 RGB 滑块做个实验。",
    "给我一道能直接作答、查看解析的概率小测验。",
  ],
  Work: [
    "把一个月的开支整理成可调整的预算图。",
    "用可调曲线比较三种不同利率的复利结果。",
    "做一个项目任务清单，可以逐项勾选并查看进度。",
  ],
};
export function Suggestions({ mode, choose }) {
  const [hidden, hide] = useState([]);
  return (
    <div className="home-suggestions">
      {prompts[mode]
        .filter((t) => !hidden.includes(t))
        .map((t) => (
          <div key={t}>
            <button className="suggest" onClick={() => choose(t)}>
              <Sparkles size={19} />
              <span>{t}</span>
            </button>
            <Tool
              label="忽略建议"
              className="dismiss"
              onClick={() => hide([...hidden, t])}
            >
              <X size={16} />
            </Tool>
          </div>
        ))}
    </div>
  );
}
export const attachmentLimit = 4;
const textMimes = new Map([
  ["txt", "text/plain"], ["md", "text/markdown"],
  ["csv", "text/csv"], ["json", "application/json"],
]);
const allowedMimes = new Set([
  ...textMimes.values(), "image/png", "image/jpeg", "image/gif", "image/webp",
]);

export function inferAttachmentMime(file) {
  const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const mime = file.type || textMimes.get(extension);
  if (!allowedMimes.has(mime)) throw Error("不支持此文件类型");
  return mime;
}

export function bytesToBase64(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(parts.join(""));
}

export function appendAttachment(list, record) {
  if (list.some(({ id }) => id === record.id) || list.length >= attachmentLimit) return list;
  return [...list, record];
}

export function Composer({
  pendingChat,
  attachments,
  uploading,
  uploadAttachments,
  removeAttachment,
  input,
  draft,
  change,
  submit,
  live,
  stop,
  isNew,
  go,
  effort,
  setEffort,
  webMode,
  setWebMode,
  model,
  notice,
}) {
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);
  const fileInput = useRef(null);
  useEffect(
    () => () => {
      if (recognition.current) recognition.current.abort();
    },
    [],
  );
  function dictate() {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    const Recognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      notice("此浏览器不支持听写，可以使用系统听写。");
      return;
    }
    const rec = new Recognition();
    rec.lang = document.documentElement.lang || "zh-CN";
    rec.onresult = (e) =>
      change((draft + " " + e.results[0][0].transcript).trim().slice(0, 5000));
    rec.onerror = (e) =>
      notice(
        e.error === "not-allowed" ? "浏览器未允许使用麦克风" : "听写未完成",
      );
    rec.onend = () => {
      recognition.current = null;
      setListening(false);
    };
    try {
      recognition.current = rec;
      rec.start();
      setListening(true);
    } catch {
      recognition.current = null;
      notice("无法启动听写");
    }
  }
  const effortLabel = effort[0].toUpperCase() + effort.slice(1);
  const webModes = { auto: "自动判断", on: "始终联网", off: "关闭联网" };
  return (
    <form
      className={
        "chat-composer " +
        (isNew || draft.includes("\n") || draft.length > 75 ? "stacked" : "")
      }
      onSubmit={(e) => {
        e.preventDefault();
        if (!live && !uploading && draft.trim()) submit();
      }}
    >
      {(attachments.length > 0 || uploading) && (
        <div className="composer-attachments" aria-live="polite">
          {attachments.map(({ id, name, summary }) => (
            <span key={id} className="attachment-chip">
              <span>{name} · {summary}</span>
              <Tool label={"移除附件 " + name} onClick={() => removeAttachment(id)}>
                <X size={14} />
              </Tool>
            </span>
          ))}
          {uploading && <span role="status">正在上传…</span>}
        </div>
      )}
      <input hidden multiple type="file" ref={fileInput}
        accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv,.json"
        onChange={({ target }) => {
          const files = Array.from(target.files);
          target.value = "";
          uploadAttachments(files);
        }}
      />
      <div className="composer-start">
        <Tool label="添加附件" disabled={pendingChat || uploading || attachments.length >= attachmentLimit}
          onClick={() => fileInput.current.click()}>
          <Paperclip size={19} />
        </Tool>
        <Menu
          label="添加内容"
          icon="plus"
          align="start"
          items={[
            ["浏览交互示例", () => go("gallery")],
            ["查看组件样式", () => go("example-styles")],
          ]}
        />
      </div>
      <textarea
        ref={input}
        aria-label="消息"
        rows={1}
        maxLength={5000}
        value={draft}
        placeholder="Ask ChatGPT"
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229 &&
            !live
          ) {
            e.preventDefault();
            if (!uploading && draft.trim()) submit();
          }
        }}
      />
      <div className="composer-end">
        <Menu
          label={"联网搜索 · " + webModes[webMode]}
          className={"web-mode web-" + webMode}
          items={[
            ["联网搜索"],
            ...Object.entries(webModes).map(([id, name]) => [
              name,
              () => setWebMode(id),
              id === webMode,
            ]),
          ]}
        >
          <Globe size={19} />
        </Menu>
        <Menu
          label="推理强度"
          className="effort"
          items={[
            [model],
            ...["low", "medium", "high"].map((v) => [
              v[0].toUpperCase() + v.slice(1),
              () => setEffort(v),
              effort === v,
            ]),
          ]}
        >
          {effortLabel}
          <Icon name="chevron" size={16} />
        </Menu>
        <Tool
          label={listening ? "结束听写" : "听写"}
          icon="mic"
          className={listening ? "is-listening" : ""}
          onClick={dictate}
        />
        {live ? (
          <Tool label="停止生成" className="commit" onClick={stop}>
            <Square size={14} fill="currentColor" />
          </Tool>
        ) : draft.trim() ? (
          <button
            type="submit"
            className="chat-tool commit"
            aria-label="发送消息"
            disabled={uploading}
            title="发送消息"
          >
            <ArrowUp size={22} />
          </button>
        ) : (
          <Tool
            label="语音输入"
            title="语音输入 · 浏览器听写"
            className="commit"
            icon="voice"
            onClick={dictate}
          />
        )}
      </div>
    </form>
  );
}
