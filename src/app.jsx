import { ReplyArticle } from "./streaming";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowDown, LoaderCircle, RotateCcw } from "lucide-react";
import {
  Navigation,
  Header,
  Composer,
  attachmentLimit,
  inferAttachmentMime,
  bytesToBase64,
  appendAttachment,
  Suggestions,
  AnswerTools,
  Timestamp,
  UserTurn,
} from "./chat-shell";
import { RenderedUI, Markdown } from "./widgets";
import { Gallery, SearchBox } from "./gallery";
import { Inspector } from "./inspector";
import { SearchSources } from "./search-sources";
import {
  api,
  generate,
  queueState,
  outstanding,
  discardState,
  flushState,
  flushAll,
  restorePending,
} from "./api";
import "./style.css";
import "./reference.css";

import "./chat-shell.css";
import "./series-chart.css";
const currentRoute = () => {
  const h = window.location.hash.slice(1);
  return h === "new" || h === "gallery" || /^[\w-]+$/.test(h) ? h : "new";
};
function App() {
  const [boot, setBoot] = useState(null),
    [bootError, setBootError] = useState(""),
    [route, setRoute] = useState(currentRoute),
    [pages, setPages] = useState({}),
    [chats, setChats] = useState([]),
    [drafts, setDrafts] = useState({});
  const [attachmentsByRoute, setAttachmentsByRoute] = useState({});
  const [uploadingByRoute, setUploadingByRoute] = useState({});
  const uploadLocks = useRef(new Set());
  const attachments = attachmentsByRoute[route] || [];
  const uploading = !!uploadingByRoute[route];
  const [collapsed, collapse] = useState(false),
    [mobile, setMobile] = useState(false),
    [search, setSearch] = useState(false),
    [inspect, setInspect] = useState(false),
    [focusMid, setFocusMid] = useState(null),
    [reading, setReading] = useState({}),
    [toast, setToast] = useState(""),
    [busy, setBusy] = useState({}),
    [warnBy, setWarn] = useState({});
  const [showLatest, setShowLatest] = useState(false);
  const [mode, setMode] = useState("Chat");
  const [effort, setEffort] = useState("medium");
  const [webMode, setWebMode] = useState(() => {
    try {
      const saved = localStorage.getItem("forma.webSearch");
      if (["on", "off"].includes(saved)) return saved;
    } catch {}
    return "auto";
  });
  useEffect(() => {
    try {
      localStorage.setItem("forma.webSearch", webMode);
    } catch {}
  }, [webMode]);
  const [pins, setPins] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("forma.pinned"));
      if (Array.isArray(saved)) return saved;
    } catch {}
    return ["example-wave", "example-gray"];
  });
  const active = useRef(route),
    scroll = useRef(null),
    stick = useRef(false),
    input = useRef(null),
    submitting = useRef(new Set()),
    lastChat = useRef("example-wave"),
    noticeTimer = useRef(),
    loaded = useRef(new Map());
  const page = pages[route],
    messages = page?.messages || [],
    current =
      messages.find((m) => m.id === focusMid) ||
      [...messages].reverse().find((m) => m.role === "assistant");
  const isNew = route === "new",
    isGallery = route === "gallery",
    live = !!busy[route] || messages.some((m) => m.status === "streaming"),
    draft = drafts[route] || "";
  function trackScroll() {
    const area = scroll.current;
    if (!area) return;
    const left = area.scrollHeight - area.scrollTop - area.clientHeight;
    stick.current = left < 90;
    setShowLatest(left > 90);
  }
  useEffect(() => {
    const area = scroll.current;
    if (!area || !page || isNew || isGallery) {
      setShowLatest(false);
      return;
    }
    if (
      !page.preset &&
      page.messages.length > 2 &&
      !new URLSearchParams(location.search).has("reply")
    ) {
      area.scrollTop = area.scrollHeight;
      stick.current = true;
    }
    const observer = new ResizeObserver(() => {
      if (stick.current) area.scrollTop = area.scrollHeight;
      setShowLatest(
        area.scrollHeight - area.scrollTop - area.clientHeight > 90,
      );
    });
    observer.observe(area);
    if (area.firstElementChild) observer.observe(area.firstElementChild);
    return () => observer.disconnect();
  }, [route, !!page]);
  function notice(text) {
    setToast(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setToast(""), 3200);
  }
  function go(id, replace = false) {
    if (active.current !== id && location.search.includes("reply=")) {
      const u = new URL(location.href);
      u.searchParams.delete("reply");
      history.replaceState(null, "", u);
    }
    flushAll();
    setMobile(false);
    setSearch(false);
    setFocusMid(null);
    if (id !== "gallery" && !id.startsWith("draft-")) lastChat.current = id;
    if (active.current !== id) {
      active.current = id;
      setRoute(id);
      stick.current = false;
      if (scroll.current) scroll.current.scrollTop = 0;
    }
    if (window.location.hash !== "#" + id)
      history[replace ? "replaceState" : "pushState"](null, "", "#" + id);
  }
  async function loadPage(id) {
    if (!id || ["gallery", "new"].includes(id) || id.startsWith("draft-"))
      return;
    const seq = (loaded.current.get(id) || 0) + 1;
    loaded.current.set(id, seq);
    try {
      const data = await api("/api/chats/" + id);
      if (loaded.current.get(id) !== seq) return;
      data.messages = data.messages.map((m) => ({
        ...m,
        state: { ...m.state, ...outstanding(m.id, m.revision) },
      }));
      setPages((old) => ({ ...old, [id]: data }));
    } catch (e) {
      if (active.current === id) {
        notice(e.message);
        go("new", true);
      }
    }
  }
  async function loadBoot() {
    try {
      const b = await api("/api/bootstrap");
      setBoot(b);
      setBootError("");
      setChats(b.chats);
      return b;
    } catch (e) {
      setBootError(e.message || "本地服务连接失败");
      return null;
    }
  }
  useEffect(() => {
    restorePending();
    loadBoot();
    const pop = () => {
      const id = currentRoute();
      active.current = id;
      setRoute(id);
      setMobile(false);
      setSearch(false);
      setFocusMid(null);
      stick.current = false;
    };
    const warn = () =>
      notice("状态已暂存在此浏览器，本地服务恢复后将继续保存。");
    const rejected = (e) => notice("控件状态未保存：" + e.detail.error);
    window.addEventListener("forma-state-rejected", rejected);
    window.addEventListener("popstate", pop);
    window.addEventListener("forma-save-error", warn);
    return () => {
      window.removeEventListener("forma-state-rejected", rejected);
      window.removeEventListener("popstate", pop);
      window.removeEventListener("forma-save-error", warn);
    };
  }, []);
  useEffect(() => {
    if (boot && !busy[route]) loadPage(route);
  }, [route, !!boot]);
  useEffect(() => {
    if (
      !page ||
      busy[route] ||
      !page.messages.some((m) => m.status === "streaming")
    )
      return;
    const t = setInterval(() => loadPage(route), 850);
    return () => clearInterval(t);
  }, [route, page?.messages, busy]);
  useEffect(() => {
    if (stick.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [
    route,
    messages.length,
    messages[messages.length - 1]?.nodes?.length,
    messages[messages.length - 1]?.text,
  ]);
  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((v) => !v);
      } else if (e.altKey && e.code === "KeyN") {
        e.preventDefault();
        go("new");
        setTimeout(() => input.current?.focus(), 30);
      } else if (e.key === "Escape") {
        setSearch(false);
        setMobile(false);
        setInspect(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  function patch(id, mid, mutate) {
    setPages((old) => {
      const p = old[id];
      if (!p) return old;
      return {
        ...old,
        [id]: {
          ...p,
          messages: p.messages.map((m) => (m.id === mid ? mutate(m) : m)),
        },
      };
    });
  }
  function stateChange(mid, changes) {
    const rev = messages.find((m) => m.id === mid)?.revision ?? 1;
    patch(route, mid, (m) => ({ ...m, state: { ...m.state, ...changes } }));
    queueState(mid, changes, rev);
  }
  async function openExample(key) {
    try {
      const d = await api("/api/examples/" + key, "POST", {});
      go(d.id);
      await loadPage(d.id);
      loadBoot();
    } catch (e) {
      notice(e.message);
    }
  }
  async function uploadAttachments(files) {
    if (!files.length || uploadLocks.current.has(route)) return;
    if (files.length + attachments.length > attachmentLimit) {
      notice("每轮最多添加 4 个附件。");
      return;
    }
    uploadLocks.current.add(route);
    setUploadingByRoute((old) => ({ ...old, [route]: true }));
    const errors = [];
    try {
      for (const file of files) {
        try {
          const mime = inferAttachmentMime(file);
          const limit = mime.startsWith("image/") ? 5 : 2;
          if (file.size > limit * 1024 ** 2) throw Error(`文件大小上限为 ${limit} MB`);
          const base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
          const record = await api("/api/attachments", "POST", { name: file.name, mime, base64 });
          setAttachmentsByRoute((old) => ({
            ...old, [route]: appendAttachment(old[route] || [], record),
          }));
        } catch (err) {
          errors.push(file.name + "：" + err.message);
        }
      }
      if (errors.length) notice(errors.join("；"));
    } finally {
      uploadLocks.current.delete(route);
      setUploadingByRoute((old) => ({ ...old, [route]: false }));
    }
  }
  function removeAttachment(id) {
    setAttachmentsByRoute((old) => ({
      ...old, [route]: (old[route] || []).filter((item) => item.id !== id),
    }));
  }
  async function submit({ retry, message, sourceId } = {}) {
    const fromComposer = message === undefined && !retry;
    if (fromComposer && uploadLocks.current.has(route)) return;
    const text = retry ? "" : (message ?? draft).trim();
    if (
      (!text && !retry) ||
      live ||
      isGallery ||
      active.current !== route ||
      submitting.current.has(route)
    )
      return;
    if (Array.from(text).length > 5000) {
      notice("消息最多可发送 5000 个字符，请缩短填写内容。");
      return;
    }
    const rid = crypto.randomUUID(),
      mid = retry || rid;
    let id = isNew ? "draft-" + rid : route;
    const prevRev = retry
      ? (messages.find((m) => m.id === retry)?.revision ?? 1)
      : 0;
    const assistant = {
      id: mid,
      created: Date.now() / 1000,
      role: "assistant",
      model: boot.model,
      text: "",
      nodes: [],
      state: {},
      events: [],
      revision: retry ? prevRev + 1 : 1,
      verify: null,
      status: "streaming",
      error: "",
    };
    const next = isNew ? { id, title: text.slice(0, 27), messages: [] } : page;
    if (!next) return;
    let lockKey = route;
    submitting.current.add(lockKey);
    if (sourceId) {
      const sourceRev = messages.find((m) => m.id === sourceId)?.revision ?? null;
      const saved = await flushState(sourceId, sourceRev);
      if (!saved.ok || active.current !== route) {
        submitting.current.delete(lockKey);
        if (!saved.ok) notice("控件状态未保存，本次发送已取消：" + saved.error);
        return;
      }
    }
    if (retry) discardState(mid, assistant.revision);
    setPages((old) => {
      const current = old[id] ?? next;
      return {
        ...old,
        [id]: {
          ...current,
          messages: retry
            ? current.messages.map((m) => (m.id === mid ? assistant : m))
            : [
                ...current.messages,
                {
                  id: "u-" + rid,
                  role: "user",
                  text,
                  status: "done",
                  created: Date.now() / 1000,
                },
                assistant,
              ],
        },
      };
    });
    setBusy((old) => ({ ...old, [id]: true }));
    if (fromComposer) {
      setDrafts((old) => ({ ...old, [route]: "" }));
      setAttachmentsByRoute((old) => ({ ...old, [route]: [] }));
    }
    if (isNew) go(id, true);
    stick.current = true;
    let established = false;
    try {
      await generate(
        {
          chatId: isNew ? null : route,
          requestId: rid,
          effort,
          webSearch: retry
            ? (messages
                .find((m) => m.id === retry)
                ?.events.find((e) => e.kind === "start")?.webMode ?? webMode)
            : webMode,
          prompt: text,
          ...(fromComposer && attachments.length
            ? { attachmentIds: attachments.map(({ id }) => id) } : {}),
          retry: retry || null,
        },
        (type, data) => {
          if (type === "start") {
            const prev = id;
            id = data.chatId;
            established = true;
            if (prev !== id) {
              submitting.current.delete(lockKey);
              lockKey = id;
              submitting.current.add(lockKey);
              setPages((old) => {
                const result = { ...old, [id]: { ...old[prev], id } };
                delete result[prev];
                return result;
              });
              setBusy((old) => {
                const result = { ...old, [id]: true };
                delete result[prev];
                return result;
              });
              if (active.current === prev) {
                go(id, true);
                stick.current = true;
              }
            }
            if (Number.isInteger(data.revision)) {
              discardState(mid, data.revision);
              patch(id, mid, (m) => ({ ...m, revision: data.revision }));
            }
            setChats((old) => [
              {
                id,
                title: next.title,
                preset: next.preset,
                updated: Date.now() / 1000,
              },
              ...old.filter((c) => c.id !== id),
            ]);
          } else if (type === "preview") {
            patch(id, mid, (m) => ({ ...m, preview: data }));
          } else if (type === "intro") {
            patch(id, mid, (m) => ({
              ...m,
              preview: undefined,
              text: data.text,
              events: [...m.events, data.event],
            }));
          } else if (type === "node") {
            patch(id, mid, (m) => ({
              ...m,
              preview: undefined,
              nodes: [...m.nodes, data.node],
              events: [...m.events, data.event],
            }));
          } else if (type === "repair") {
            if (Number.isInteger(data.revision)) discardState(mid, data.revision);
            patch(id, mid, (m) => ({
              ...m,
              preview: undefined,
              state: {},
              verify: null,
              revision: Number.isInteger(data.revision) ? data.revision : m.revision,
              events: data.event ? [...m.events, data.event] : m.events,
            }));
          } else if (type === "linked") {
            if (Number.isInteger(data.revision)) discardState(mid, data.revision);
            patch(id, mid, (m) => ({
              ...m,
              text: data.text,
              nodes: data.nodes,
              ...(data.state !== undefined ? { state: data.state } : {}),
              ...(Number.isInteger(data.revision) ? { revision: data.revision } : {}),
              preview: undefined,
            }));
          } else if (type === "verify") {
            patch(id, mid, (m) => ({
              ...m,
              verify: data.report ?? data.verify ?? null,
              events: data.event ? [...m.events, data.event] : m.events,
            }));
          } else if (type === "diagnostic") {
            patch(id, mid, (m) => ({
              ...m,
              events: [...m.events, { ...data, ...data.event, kind: "diagnostic" }],
            }));
          } else if (["lookup", "web_search", "web_results"].includes(type)) {
            patch(id, mid, (m) => ({
              ...m,
              events: [...m.events, data.event],
            }));
          } else if (type === "fallback") {
            patch(id, mid, (m) => ({
              ...m,
              fallback: data.text,
              events: [...m.events, data.event],
            }));
          } else if (type === "finish") {
            patch(id, mid, (m) => ({
              ...m,
              preview: undefined,
              status: data.status,
              error: data.error,
              events: data.events,
              revision: Number.isInteger(data.revision) ? data.revision : m.revision,
              verify: data.verify !== undefined ? data.verify : m.verify,
            }));
          }
        },
      );
      if (established) await loadPage(id);
    } catch (e) {
      if (established) await loadPage(id);
      else if (isNew) {
        setDrafts((old) => ({ ...old, new: text }));
        if (active.current === id) go("new", true);
      } else {
        if (!retry && message === undefined)
          setDrafts((old) => ({ ...old, [id]: text }));
        await loadPage(id);
      }
      notice(e.message || "生成请求失败");
    } finally {
      submitting.current.delete(lockKey);
      setBusy((old) => {
        const v = { ...old };
        delete v[id];
        return v;
      });
      loadBoot();
    }
  }
  async function stop() {
    const mid = [...messages]
      .reverse()
      .find((m) => m.status === "streaming")?.id;
    if (mid) {
      try {
        const stopped = await api("/api/messages/" + mid + "/stop", "POST", {});
        notice(stopped.requested ? "已请求停止生成" : "这条回答已结束");
      } catch (e) {
        notice(e.message);
      }
    }
  }
  function showInspector(mid) {
    setFocusMid(mid);
    setInspect(true);
  }
  function openInspector() {
    if (isGallery) go(lastChat.current || "new");
    setMobile(false);
    setInspect(true);
  }
  function setWarnings(mid, v) {
    setWarn((old) =>
      JSON.stringify(old[mid] || []) === JSON.stringify(v)
        ? old
        : { ...old, [mid]: v },
    );
  }
  function pinCurrent() {
    const next = pins.includes(route)
      ? pins.filter((id) => id !== route)
      : [...pins, route];
    setPins(next);
    try {
      localStorage.setItem("forma.pinned", JSON.stringify(next));
    } catch {}
  }
  function changeDraft(value) {
    setDrafts((old) => ({ ...old, [route]: value }));
  }
  function useSuggestion(value) {
    changeDraft(value);
    input.current?.focus();
  }
  async function copy(text, success = "已复制") {
    try {
      await navigator.clipboard.writeText(text);
      notice(success);
    } catch {
      notice("浏览器未允许复制");
    }
  }
  function share(mid) {
    const url = new URL(location.href);
    url.searchParams.delete("reply");
    if (mid) url.searchParams.set("reply", mid);
    copy(url.href, "本机链接已复制");
  }
  useEffect(() => {
    const reply = new URLSearchParams(location.search).get("reply");
    if (reply && messages.some((m) => m.id === reply))
      document
        .getElementById("reply-" + reply)
        ?.scrollIntoView({ block: "start" });
  }, [route, !!page]);
  useEffect(() => {
    document.title =
      (page?.title || (isGallery ? "示例库" : "New chat")) +
      " · Forma 本机 Demo";
  }, [page?.title, isGallery]);
  if (!boot)
    return (
      <div className="startup">
        <strong>Forma</strong>
        {bootError ? (
          <>
            <p>{bootError}</p>
            <button onClick={loadBoot}>重新连接</button>
          </>
        ) : (
          <LoaderCircle className="spin" size={18} />
        )}
      </div>
    );
  return (
    <div
      className={
        "shell " +
        (collapsed ? "collapsed " : "") +
        (mobile ? "mobile-open" : "")
      }
    >
      {mobile && (
        <button
          className="nav-scrim"
          aria-label="收起导航"
          onClick={() => setMobile(false)}
        />
      )}
      <Navigation
        {...{ chats, pins, route, go, openExample, notice }}
        examples={boot.examples}
        configured={boot.configured}
        model={boot.model}
        close={() => {
          if (mobile) setMobile(false);
          else collapse(true);
        }}
        search={() => setSearch(true)}
        inspector={openInspector}
      />
      <main className={"main chat-main " + (isNew ? "home" : "")}>
        <Header
          title={isGallery ? "示例库" : page?.title || ""}
          {...{ isNew, isGallery, collapsed, go, mode, setMode }}
          expand={() => collapse(false)}
          openNav={() => setMobile(true)}
          inspect={openInspector}
          share={() => share()}
          pinned={pins.includes(route)}
          togglePin={pinCurrent}
        />
        {isGallery ? (
          <div className="gallery-scroll">
            <Gallery
              examples={boot.examples}
              open={openExample}
              back={() => go(lastChat.current || "example-wave")}
            />
          </div>
        ) : (
          <>
            <div
              className="conversation-scroll"
              ref={scroll}
              onScroll={trackScroll}
            >
              <div
                className={
                  "conversation " + (isNew ? "empty-conversation" : "")
                }
              >
                {isNew ? (
                  <h1 className="home-title">What’s on your mind today?</h1>
                ) : !page ? (
                  <div className="page-loading">
                    <LoaderCircle className="spin" size={20} /> 正在打开对话…
                  </div>
                ) : (
                  messages.map((m, i) =>
                    m.role === "user" ? (
                      <React.Fragment key={m.id}>
                        {(!i ||
                          m.created - messages[i - 1]?.created > 3600) && (
                          <Timestamp seconds={m.created} />
                        )}
                        <UserTurn
                          m={m}
                          copy={copy}
                          share={() => share()}
                          quote={useSuggestion}
                        />
                      </React.Fragment>
                    ) : (
                      <ReplyArticle
                        key={m.id}
                        id={m.id}
                        live={!!busy[route] && m.status === "streaming"}
                      >
                        <SearchSources message={m} />
                        {(m.preview?.text || m.text) && (
                          <Markdown text={m.preview?.text ?? m.text} chat />
                        )}
                        {reading[m.id] && m.fallback && (
                          <section className="reading-panel">
                            <Markdown text={m.fallback} chat />
                          </section>
                        )}
                        {!reading[m.id] &&
                          (!!m.nodes?.length || !!m.preview?.node) && (
                            <RenderedUI
                              message={m}
                              sending={live}
                              sendMessage={(text) =>
                                submit({ message: text, sourceId: m.id })
                              }
                              notice={notice}
                              change={(changes) => stateChange(m.id, changes)}
                              onWarnings={(warnings, diagnostics = []) => setWarnings(m.id, { warnings, diagnostics })}
                            />
                          )}
                        {m.status === "streaming" &&
                          !m.preview &&
                          !m.text &&
                          !m.nodes?.length && (
                            <div
                              className="generating"
                              role="status"
                              aria-label="正在生成回答"
                            >
                              <i />
                            </div>
                          )}
                        {m.error && (
                          <p className="widget-notice" role="status">
                            {m.error}
                          </p>
                        )}
                        {m.status === "stopped" && (
                          <p className="subtle">已停止生成。</p>
                        )}
                        {["stopped", "error", "interrupted"].includes(
                          m.status,
                        ) &&
                          i === messages.length - 1 && (
                            <button
                              className="retry"
                              onClick={() => submit({ retry: m.id })}
                            >
                              <RotateCcw size={14} />
                              重新生成
                            </button>
                          )}
                        {m.status !== "streaming" && (
                          <AnswerTools
                            m={m}
                            copy={copy}
                            share={() => share(m.id)}
                            inspect={() => showInspector(m.id)}
                            readText={[m.text, m.fallback]
                              .filter(Boolean)
                              .join("\n\n")}
                            reading={reading[m.id]}
                            notice={notice}
                            toggleReading={() =>
                              setReading((old) => ({
                                ...old,
                                [m.id]: !old[m.id],
                              }))
                            }
                          />
                        )}
                      </ReplyArticle>
                    ),
                  )
                )}
              </div>
            </div>
            <footer className="chat-footer">
              {!isNew && showLatest && (
                <button
                  type="button"
                  className="to-latest"
                  aria-label="滚动到最新回答"
                  title="滚动到最新回答"
                  onClick={() =>
                    scroll.current?.scrollTo({
                      top: scroll.current.scrollHeight,
                      behavior: matchMedia("(prefers-reduced-motion: reduce)")
                        .matches
                        ? "instant"
                        : "smooth",
                    })
                  }
                >
                  <ArrowDown size={17} />
                </button>
              )}
              {!isNew && (
                <p className="chat-disclaimer">
                  ChatGPT can make mistakes. Check important info.
                </p>
              )}
              <Composer
                pendingChat={route.startsWith("draft-")}
                attachments={attachments}
                uploading={uploading}
                uploadAttachments={uploadAttachments}
                removeAttachment={removeAttachment}
                model={boot.model}
                key={route.startsWith("draft-") ? "pending" : route}
                {...{
                  input,
                  draft,
                  submit,
                  live,
                  stop,
                  isNew,
                  go,
                  effort,
                  setEffort,
                  webMode,
                  setWebMode,
                  notice,
                }}
                change={changeDraft}
              />
              {isNew && <Suggestions mode={mode} choose={useSuggestion} />}
            </footer>
          </>
        )}
      </main>
      {inspect && !isGallery && (
        <Inspector
          message={current}
          model={current?.model || boot.model}
          {...warnBy[current?.id]}
          close={() => setInspect(false)}
        />
      )}
      {search && (
        <SearchBox chats={chats} close={() => setSearch(false)} open={go} />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
