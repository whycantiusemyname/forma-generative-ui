"""Tiered post-generation verifier for Forma UI trees (Tier 0 / 1 / 2).

Uses a strict NO-OP Node runtime helper (`verify_runtime.mjs`) with an optional
lazy persistent daemon for fast repeated Tier 1 / Tier 2 checks, and falls back
honestly to `skipped` coverage whenever Node is unavailable.
"""

import atexit
import json
import re
import subprocess
import threading
import time
from pathlib import Path

from . import store, tools
from .sandbox_contract import (
    ALLOWED_SANDBOX_CAPABILITIES,
    SANDBOX_LITERAL_FIELDS,
    SANDBOX_MAX_PROPS_BYTES,
    collect_sandbox_hashes,
)

SCRIPT_PATH = Path(__file__).resolve().with_name("verify_runtime.mjs")
TEMPLATE_RE = re.compile(r"\{\{[^{}]+\}\}")

# Static external-network / CDN patterns forbidden inside sandbox-app code.
EXTERNAL_HTML_PATTERNS = (
    (
        re.compile(
            r"""<\s*script\b[^>]*\bsrc\s*=\s*(?:["']\s*)?(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.html 禁止引用外部 <script src> 资源。",
    ),
    (
        re.compile(
            r"""<\s*link\b[^>]*\bhref\s*=\s*(?:["']\s*)?(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.html 禁止引用外部 <link href> 资源。",
    ),
    (
        re.compile(
            r"""@import\s+(?:url\(\s*)?["']?\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.html 禁止使用外部 @import 样式。",
    ),
    (
        re.compile(
            r"""\bfetch\s*\(\s*["'`]\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.html 禁止调用外部 fetch 网络请求。",
    ),
    (
        re.compile(r"""\bnew\s+WebSocket\s*\(""", re.IGNORECASE),
        "sandbox-app.html 禁止创建 WebSocket 连接。",
    ),
    (
        re.compile(r"""\bnew\s+EventSource\s*\(""", re.IGNORECASE),
        "sandbox-app.html 禁止创建 EventSource 连接。",
    ),
)

EXTERNAL_CSS_PATTERNS = (
    (
        re.compile(
            r"""@import\s+(?:url\(\s*)?["']?\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.css 禁止使用外部 @import 样式。",
    ),
    (
        re.compile(
            r"""\burl\(\s*["']?\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.css 禁止引用外部 url() 网络资源。",
    ),
)

EXTERNAL_JS_PATTERNS = (
    (
        re.compile(
            r"""\bfetch\s*\(\s*["'`]\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.js 禁止调用外部 fetch 网络请求。",
    ),
    (
        re.compile(r"""\bnew\s+WebSocket\s*\(""", re.IGNORECASE),
        "sandbox-app.js 禁止创建 WebSocket 连接。",
    ),
    (
        re.compile(r"""\bnew\s+EventSource\s*\(""", re.IGNORECASE),
        "sandbox-app.js 禁止创建 EventSource 连接。",
    ),
    (
        re.compile(
            r"""\bimport\s*\(\s*["'`]\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.js 禁止动态导入外部 URL 模块。",
    ),
    (
        re.compile(
            r"""\bfrom\s+["']\s*(?:https?:|//)""",
            re.IGNORECASE,
        ),
        "sandbox-app.js 禁止导入外部 URL 模块。",
    ),
)

_DEFAULT_ALLOWED_TOOLS = None


def default_allowed_tools():
    global _DEFAULT_ALLOWED_TOOLS
    if _DEFAULT_ALLOWED_TOOLS is None:
        registry = tools.create_default_registry()
        _DEFAULT_ALLOWED_TOOLS = [
            item["function"]["name"] for item in registry.describe_for_model()
        ]
    return list(_DEFAULT_ALLOWED_TOOLS)


def _contains_template(value, skip_keys=()):
    if isinstance(value, str):
        return bool(TEMPLATE_RE.search(value))
    if isinstance(value, list):
        return any(_contains_template(item) for item in value)
    if isinstance(value, dict):
        return any(
            _contains_template(v)
            for k, v in value.items()
            if k not in skip_keys
        )
    return False


def classify_nodes(nodes):
    """Return (tier, has_dsl_dynamic, has_sandbox)."""
    has_sandbox = False
    has_dsl_dynamic = False
    has_v2_protocol = False

    for node in nodes or ():
        if not isinstance(node, dict):
            continue
        kind = node.get("type")
        props = node.get("props") if isinstance(node.get("props"), dict) else {}
        if kind == "sandbox-app":
            has_sandbox = True
            if "when" in node or "when" in props or "on" in props:
                has_dsl_dynamic = True
            elif _contains_template(props, skip_keys=SANDBOX_LITERAL_FIELDS):
                has_dsl_dynamic = True
            continue
        if kind == "protocol" and props.get("version") == 2:
            has_v2_protocol = True
            continue
        if (
            kind in ("state", "computed", "lifecycle", "each", "group")
            or "when" in node
            or "when" in props
            or "on" in props
            or _contains_template(props)
        ):
            has_dsl_dynamic = True

    if not has_sandbox and has_v2_protocol:
        has_dsl_dynamic = True

    if has_sandbox:
        tier = 2
    elif has_dsl_dynamic:
        tier = 1
    else:
        tier = 0
    return tier, has_dsl_dynamic, has_sandbox


def _static_check(nodes, allowed_tools):
    blocking = []
    warnings = []
    v2 = store.detect_protocol_version(nodes) == 2
    seen_visual = set()
    visual_started = False
    lifecycle_seen = False

    for idx, node in enumerate(nodes or ()):
        if not isinstance(node, dict):
            blocking.append(
                {
                    "nodeId": f"#{idx}",
                    "field": "node",
                    "stage": "static",
                    "message": "节点记录必须是对象。",
                }
            )
            continue
        ident = node.get("id")
        kind = node.get("type")
        parent = node.get("parent") or "root"
        props = node.get("props") if isinstance(node.get("props"), dict) else {}

        if not isinstance(ident, str) or not ident:
            blocking.append(
                {
                    "nodeId": "",
                    "field": "id",
                    "stage": "static",
                    "message": "节点缺少有效 id。",
                }
            )
            continue
        if not isinstance(kind, str) or not kind:
            blocking.append(
                {
                    "nodeId": ident,
                    "field": "type",
                    "stage": "static",
                    "message": "节点缺少有效 type。",
                }
            )
            continue

        if kind in store.META:
            if kind == "lifecycle":
                from .generation import lifecycle_error

                if lifecycle_seen:
                    field = "type"
                elif node.get("parent") != "root":
                    field = "parent"
                elif "when" in node:
                    field = "when"
                else:
                    field = lifecycle_error(node.get("props"), store.state_key_sets(nodes), allowed_tools)
                if field:
                    blocking.append({
                        "nodeId": ident, "field": field, "stage": "static",
                        "message": f"lifecycle 的 {field} 无效或重复。",
                    })
                lifecycle_seen = True
            if visual_started or parent != "root":
                blocking.append(
                    {
                        "nodeId": ident,
                        "field": "parent",
                        "stage": "static",
                        "message": "元节点声明必须位于视觉节点之前且位于 root 下。",
                    }
                )
            continue

        visual_started = True
        if v2 and ident in seen_visual:
            blocking.append(
                {
                    "nodeId": ident,
                    "field": "id",
                    "stage": "static",
                    "message": f"节点 id {ident} 重复。",
                }
            )
            continue
        if parent != "root" and parent not in seen_visual:
            blocking.append(
                {
                    "nodeId": ident,
                    "field": "parent",
                    "stage": "static",
                    "message": f"父节点 {parent} 不存在或未先声明。",
                }
            )
            continue
        seen_visual.add(ident)

        if kind == "sandbox-app":
            _static_check_sandbox(ident, props, blocking, warnings)

    return blocking, warnings


def _static_check_sandbox(node_id, props, blocking, warnings):
    html = props.get("html")
    if not isinstance(html, str) or not html.strip():
        blocking.append(
            {
                "nodeId": node_id,
                "field": "html",
                "stage": "static",
                "message": "sandbox-app.html 不能为空。",
            }
        )
    css = props.get("css", "")
    if not isinstance(css, str):
        blocking.append(
            {
                "nodeId": node_id,
                "field": "css",
                "stage": "static",
                "message": "sandbox-app.css 必须是字符串。",
            }
        )
        css = ""
    js = props.get("js", "")
    if not isinstance(js, str):
        blocking.append(
            {
                "nodeId": node_id,
                "field": "js",
                "stage": "static",
                "message": "sandbox-app.js 必须是字符串。",
            }
        )
        js = ""

    encoded_bytes = len(store.encode(props).encode("utf-8"))
    if encoded_bytes > SANDBOX_MAX_PROPS_BYTES:
        blocking.append(
            {
                "nodeId": node_id,
                "field": "props",
                "stage": "static",
                "message": f"sandbox-app 属性体积 ({encoded_bytes} B) 超过 {SANDBOX_MAX_PROPS_BYTES} B 上限。",
            }
        )

    for field, content, patterns in (
        ("html", html if isinstance(html, str) else "", EXTERNAL_HTML_PATTERNS),
        ("css", css, EXTERNAL_CSS_PATTERNS),
        ("js", js, EXTERNAL_JS_PATTERNS),
    ):
        if not content:
            continue
        for pattern, message in patterns:
            if pattern.search(content):
                blocking.append(
                    {
                        "nodeId": node_id,
                        "field": field,
                        "stage": "static",
                        "message": message,
                    }
                )

    caps = props.get("capabilities")
    if isinstance(caps, list):
        unknown_caps = [
            c
            for c in caps
            if isinstance(c, str) and c not in ALLOWED_SANDBOX_CAPABILITIES
        ]
        if unknown_caps:
            warnings.append(
                {
                    "nodeId": node_id,
                    "field": "capabilities",
                    "stage": "static",
                    "message": (
                        "sandbox-app 请求了未开放的权限："
                        + ", ".join(unknown_caps)
                        + "（当前仅放行 state, resize）。"
                    ),
                }
            )


class _NodeWorker:
    """Lazy persistent line-delimited JSON worker for verify_runtime.mjs."""

    def __init__(self, node_cmd):
        self.node_cmd = node_cmd
        self._lock = threading.Lock()
        self._proc = None

    def _spawn(self):
        kwargs = {}
        create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if create_no_window:
            kwargs["creationflags"] = create_no_window
        return subprocess.Popen(
            [self.node_cmd, str(SCRIPT_PATH), "--daemon"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            **kwargs,
        )

    def _kill(self, proc):
        if proc is None:
            return
        try:
            proc.kill()
        except OSError:
            pass
        try:
            proc.wait(timeout=2)
        except Exception:
            pass

    def close(self):
        with self._lock:
            proc = self._proc
            self._proc = None
            if proc is not None:
                try:
                    if proc.stdin:
                        proc.stdin.close()
                except OSError:
                    pass
                self._kill(proc)

    def request(self, payload, timeout=10.0):
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._lock:
            if self._proc is None or self._proc.poll() is not None:
                self._proc = self._spawn()
            proc = self._proc
            timer = threading.Timer(timeout, self._kill, args=(proc,))
            timer.daemon = True
            timer.start()
            try:
                proc.stdin.write(line)
                proc.stdin.flush()
                raw = proc.stdout.readline()
                if not raw:
                    raise RuntimeError("daemon_eof")
                return json.loads(raw)
            except Exception:
                self._proc = None
                self._kill(proc)
                raise
            finally:
                timer.cancel()


_DAEMONS_LOCK = threading.Lock()
_DAEMONS = {}


def _get_daemon(node_cmd):
    with _DAEMONS_LOCK:
        worker = _DAEMONS.get(node_cmd)
        if worker is None:
            worker = _NodeWorker(node_cmd)
            _DAEMONS[node_cmd] = worker
        return worker


def shutdown_daemon():
    """Terminate all active persistent verify_runtime.mjs workers."""
    with _DAEMONS_LOCK:
        workers = list(_DAEMONS.values())
        _DAEMONS.clear()
    for worker in workers:
        worker.close()


atexit.register(shutdown_daemon)


def _run_node_oneshot(node_cmd, payload, timeout=15.0):
    kwargs = {}
    create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if create_no_window:
        kwargs["creationflags"] = create_no_window
    raw_in = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    proc = subprocess.run(
        [node_cmd, str(SCRIPT_PATH)],
        input=raw_in,
        text=True,
        encoding="utf-8",
        capture_output=True,
        timeout=timeout,
        **kwargs,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        raise RuntimeError(proc.stderr.strip() or f"node_exit_{proc.returncode}")
    return json.loads(proc.stdout.strip().splitlines()[-1])


def _invoke_runtime(node_cmd, payload, use_daemon=True):
    """Run verify_runtime.mjs via daemon (with one-shot fallback).

    Returns parsed response dict, or None if Node is unavailable.
    """
    if not node_cmd or not isinstance(node_cmd, str):
        return None
    if use_daemon:
        try:
            return _get_daemon(node_cmd).request(payload)
        except FileNotFoundError:
            return None
        except Exception:
            # Daemon died or timed out; fall back cleanly to one-shot subprocess.
            pass
    try:
        return _run_node_oneshot(node_cmd, payload)
    except FileNotFoundError:
        return None
    except Exception:
        return None


def verify_nodes(
    nodes,
    revision=1,
    allow_browser=False,
    node_cmd="node",
    allowed_tools=None,
    use_daemon=True,
):
    started = time.monotonic()
    node_list = list(nodes) if isinstance(nodes, (list, tuple)) else []
    tier, has_dsl_dynamic, has_sandbox = classify_nodes(node_list)
    source_hashes = collect_sandbox_hashes(node_list)

    coverage = {
        "static": "pass",
        "defaultEval": "skipped",
        "scriptedChecks": "skipped",
        "sandboxCompile": "skipped",
        "browserCheck": "skipped",
    }
    skip_reasons = []
    blocking = []
    warnings = []

    def add_skip(reason):
        if reason not in skip_reasons:
            skip_reasons.append(reason)

    tools_list = list(allowed_tools) if allowed_tools is not None else []
    if tier and allowed_tools is None:
        tools_list = default_allowed_tools()
    static_blocking, static_warnings = _static_check(node_list, tools_list)
    blocking.extend(static_blocking)
    warnings.extend(static_warnings)
    if static_blocking:
        coverage["static"] = "fail"

    node_unavailable = False

    if tier == 0:
        add_skip("static_v1")
    else:
        if has_sandbox and has_dsl_dynamic:
            mode = "both"
        elif has_sandbox:
            mode = "sandbox_compile"
        else:
            mode = "dsl"

        runtime_result = _invoke_runtime(
            node_cmd,
            {
                "mode": mode,
                # Lifecycle handlers are verified statically. Preserve their v2
                # marker without exposing automatic events to the smoke runner.
                "nodes": [
                    {**node, "type": "protocol", "props": {"version": 2}}
                    if node.get("type") == "lifecycle" else node
                    for node in node_list
                ],
                "allowedTools": tools_list,
            },
            use_daemon=use_daemon,
        )

        if runtime_result is None or not runtime_result.get("ok"):
            node_unavailable = True
            add_skip("node_unavailable")
            if has_sandbox:
                warnings.append(
                    {
                        "nodeId": "",
                        "field": "sandboxCompile",
                        "stage": "sandboxCompile",
                        "message": "Node 运行时不可用，无法编译校验 sandbox-app，已禁止自动运行。",
                    }
                )
        else:
            if mode in ("dsl", "both"):
                coverage["defaultEval"] = runtime_result.get("defaultEval", "fail")
                coverage["scriptedChecks"] = runtime_result.get(
                    "scriptedChecks", "fail"
                )
            else:
                add_skip("no_dsl_dynamic")

            if mode in ("sandbox_compile", "both"):
                coverage["sandboxCompile"] = runtime_result.get(
                    "sandboxCompile", "fail"
                )
            else:
                add_skip("no_sandbox")

            blocking.extend(runtime_result.get("blocking") or [])
            warnings.extend(runtime_result.get("warnings") or [])

        if node_unavailable:
            if not has_sandbox:
                add_skip("no_sandbox")
            if not has_dsl_dynamic:
                add_skip("no_dsl_dynamic")

    if not allow_browser:
        add_skip("browser_check_disabled")
    else:
        add_skip("browser_unavailable")

    ok = len(blocking) == 0
    if has_sandbox and coverage["sandboxCompile"] != "pass":
        ok = False
    if has_sandbox and has_dsl_dynamic and coverage["defaultEval"] != "pass":
        ok = False

    duration_ms = round((time.monotonic() - started) * 1000)
    return {
        "ok": ok,
        "tier": tier,
        "revision": revision if type(revision) is int else 1,
        "hasDslDynamic": has_dsl_dynamic,
        "hasSandbox": has_sandbox,
        "sourceHashes": source_hashes,
        "coverage": coverage,
        "skipReasons": skip_reasons,
        "blocking": blocking,
        "warnings": warnings,
        "durationMs": duration_ms,
    }
