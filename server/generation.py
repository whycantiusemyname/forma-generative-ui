import json
import re
import time
import urllib.error
import urllib.request

from . import catalog, providers, store, verifier, web_search
from .preview import preview_record
from .reading import description
from .sandbox_contract import SANDBOX_MAX_PROPS_BYTES

COMPONENTS = catalog.COMPONENTS
KEY = store.KEY
detect_protocol_version = store.detect_protocol_version


def encodable(record):
    # Python's JSON decoder accepts isolated UTF-16 surrogates; SQLite and SSE need UTF-8.
    try:
        store.encode(record).encode("utf-8")
        return True
    except (UnicodeEncodeError, RecursionError):
        return False


class Records:
    """Decode complete objects immediately, even when provider deltas split one line."""

    def __init__(self):
        self.buffer = ""
        self.decoder = json.JSONDecoder()
        self.skipped = 0

    def feed(self, delta):
        self.buffer += delta
        while True:
            start = self.buffer.find("{")
            if start < 0:
                self.buffer = self.buffer[-160:]
                return
            self.buffer = self.buffer[start:]
            try:
                obj, end = self.decoder.raw_decode(self.buffer)
            except ValueError:
                new_line = re.search(r'\n\s*(?=\{\s*"(?:type|id|parent)")', self.buffer)
                if new_line and self.buffer[: new_line.start()].rstrip().endswith("}"):
                    self.buffer = self.buffer[new_line.end() :]
                    self.skipped += 1
                    continue
                return
            self.buffer = self.buffer[end:]
            if isinstance(obj, dict):
                yield obj


def summarize_v2(nodes, saved, budget):
    summary = {
        "protocolVersion": 2,
        "truncated": True,
        "state": {},
        "computed": [],
        "nodes": [],
    }
    values = dict(saved)
    samples = {}
    computed = []

    def fits():
        return len(store.encode(summary)) <= budget

    for node in nodes:
        p, kind = node["props"], node["type"]
        if kind == "state":
            values = {**store.state_values(p), **values}
        elif kind == "computed":
            computed.extend(item["name"] for item in store.computed_items(p))

    def targets(actions):
        for action in actions if isinstance(actions, list) else [actions]:
            yield {k: action[k] for k in ("op", "target", "targets") if k in action}
            for branch in ("then", "else"):
                yield from targets(action.get(branch, []))

    for name in computed:
        summary["computed"].append(name)
        if not fits():
            summary["computed"].pop()
            break
    for key, value in values.items():
        if isinstance(value, list):
            summary["state"][key] = {"type": "array", "count": len(value)}
            samples[key] = value[:3]
        else:
            summary["state"][key] = {
                "type": {
                    dict: "object",
                    str: "string",
                    bool: "boolean",
                    int: "number",
                    float: "number",
                    type(None): "null",
                }[type(value)]
            }
            samples[key] = value
        if not fits():
            del summary["state"][key], samples[key]
            break
    for node in nodes:
        brief = {k: node[k] for k in ("id", "parent", "type", "when") if k in node}
        p = node["props"]
        if node["type"] == "each":
            brief["each"] = p
        if "bind" in p:
            brief["bind"] = p["bind"]
        if "on" in p:
            brief["on"] = {
                event: list(targets(actions)) for event, actions in p["on"].items()
            }
        summary["nodes"].append(brief)
        if not fits():
            summary["nodes"].pop()
            break
    for key, sample in samples.items():
        info = summary["state"][key]
        field = "sample" if info["type"] == "array" else "value"
        if field == "sample":
            info[field] = []
            for item in sample:
                info[field].append(item)
                if not fits():
                    info[field].pop()
                    break
        else:
            info[field] = sample
        if not fits():
            del info[field]
    return summary


def context_for(chat, mid):
    history = store.recent_messages(chat, exclude_mid=mid, limit=12)
    for message in history:
        if "displayNodes" in message:
            message["nodes"] = message["displayNodes"]
    latest = next(
        (m for m in reversed(history) if m["role"] == "assistant" and m["nodes"]), None
    )
    turns = []
    remaining = 18000
    for m in reversed(history):
        current = not turns
        text = m["text"] if current else m["text"][:2500]
        if m["role"] == "assistant" and m["nodes"]:
            fields = {"state": m["state"], "nodes": m["nodes"]}
            budget = min(9500, remaining - len(text) - 34)
            if (
                store.detect_protocol_version(m["nodes"]) == 2
                and len(store.encode(fields)) > budget
            ):
                fields = summarize_v2(m["nodes"], m["state"], budget)
            elif store.detect_protocol_version(m["nodes"]) == 1 and (
                m is not latest or len(store.encode(fields)) > 9500
            ):
                fields["nodes"] = [
                    {
                        "id": n["id"],
                        "type": n["type"],
                        **{
                            k: n["props"][k]
                            for k in ("bind", "label", "title", "default")
                            if k in n["props"]
                        },
                    }
                    for n in m["nodes"][:48]
                ]
            view = store.encode(fields)
            if len(view) <= remaining:
                text += "\nPrevious UI and saved values: " + view
        if not current and len(text) > remaining:
            break
        if text:
            turns.append({"role": m["role"], "content": text})
            remaining -= len(text)
    prior = [n["type"] for n in latest["nodes"]] if latest else []
    return list(reversed(turns)), prior


def upstream(api, prompt, turns, effort, web_mode="auto", attachments=None):
    if not api.key and api.provider != "ollama":
        raise RuntimeError(
            f"尚未配置 {api.key_variable}。请在环境变量或仓库的 .env 中设置后重启服务。"
        )
    request = providers.build_request(
        api, prompt, turns, effort, web_mode, attachments=attachments
    )
    try:
        return urllib.request.urlopen(request, timeout=100)
    except urllib.error.HTTPError as exc:
        try:
            info = json.loads(exc.read(12000))["error"]
            detail = str(info.get("message", "")).replace(api.key, "[redacted]")[:300]
        except (KeyError, ValueError, TypeError):
            detail = ""
        raise RuntimeError(f"{api.name} 返回 HTTP {exc.code}。{detail}") from None
    except (OSError, urllib.error.URLError) as exc:
        raise RuntimeError(f"连接 {api.name} 失败，请检查本机网络或代理。") from exc


def model_records(chat, mid, cancel, api, effort="low", web_mode="auto", attachments=None):
    turns, prior = context_for(chat, mid)
    names = catalog.initial_names(turns[-1]["content"], prior)
    return (
        yield from _model_turn(
            turns, names, cancel, api, effort, web_mode, attachments=attachments
        )
    )


def _model_turn(
    turns, names, cancel, api, effort, web_mode, repair=False, attachments=None
):
    max_attempts = 1 if repair else 3
    for attempt in range(max_attempts):
        if cancel.is_set():
            return
        parser = Records()
        requested = None
        emitted = False
        completed = False
        raw = ""
        next_preview = 0.0
        previous_preview = None
        evidence = web_search.SearchEvidence()
        held = []
        provider = getattr(api, "provider", "openai")
        responses_api = provider in ("openai", "deepseek")
        if web_mode == "on" and not responses_api:
            raise RuntimeError(
                f"{getattr(api, 'name', provider)} 暂不支持强制联网搜索，请切换为自动/关闭联网或使用 OpenAI / DeepSeek。"
            )
        user_prompt = turns[-1]["content"] if turns else None
        req_args = (
            api,
            catalog.instructions(
                names, final=attempt + 1 == max_attempts, prompt=user_prompt
            ),
            turns,
            effort,
            web_mode,
        )
        stream_ctx = (
            upstream(*req_args, attachments=attachments)
            if attachments
            else upstream(*req_args)
        )
        with stream_ctx as stream:
            if responses_api:
                event_name = ""
                for line in stream:
                    if cancel.is_set():
                        return
                    if not line.strip():
                        event_name = ""
                    if line.startswith(b"event:"):
                        event_name = line[6:].strip().decode()
                    if not line.startswith(b"data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == b"[DONE]":
                        continue
                    packet = json.loads(data)
                    kind = packet.get("type") or event_name
                    if web_mode != "off" and evidence.observe(kind, packet):
                        yield "web_search", None
                    if held and evidence.completed:
                        for record in held:
                            yield "item", record
                        held.clear()
                    if kind in ("response.output_text.delta", "response.refusal.delta"):
                        delta = packet.get("delta", "")
                        raw += delta
                        if len(raw) > 180000:
                            raise RuntimeError("本次回答超出了页面的长度上限。")
                        for record in parser.feed(delta):
                            previous_preview = None
                            if record.get("type") == "lookup":
                                if not emitted and requested is None:
                                    requested = record.get("names") or []
                            elif requested is None:
                                emitted = True
                                if web_mode == "on" and not evidence.completed:
                                    held.append(record)
                                else:
                                    yield "item", record
                        now = time.monotonic()
                        allow_preview = web_mode != "on" or evidence.completed
                        if (
                            allow_preview
                            and requested is None
                            and parser.buffer
                            and now >= next_preview
                        ):
                            next_preview = now + 0.035
                            preview = preview_record(parser.buffer)
                            if preview is not None and preview != previous_preview:
                                previous_preview = preview
                                yield "preview", preview
                    elif kind == "response.completed":
                        completed = True
                        usage = (packet.get("response") or {}).get("usage") or {}
                        if isinstance(usage.get("input_tokens"), int):
                            yield "usage", usage["input_tokens"]
                        break
                    elif kind in ("error", "response.failed", "response.incomplete"):
                        reason = (
                            (packet.get("response") or {}).get("incomplete_details") or {}
                        ).get("reason")
                        if kind == "response.incomplete" and reason == "max_output_tokens":
                            raise RuntimeError(
                                "模型思考与输出超出了长度上限，这一轮提前截断。可重试或调低思考深度。"
                            )
                        raise RuntimeError("模型未完成这一轮生成。已收到的组件可以重试。")
            else:
                def raw_packets():
                    ev_name = ""
                    for line in stream:
                        if cancel.is_set():
                            return
                        if not line.strip():
                            ev_name = ""
                        if line.startswith(b"event:"):
                            ev_name = line[6:].strip().decode()
                        if not line.startswith(b"data:"):
                            continue
                        data = line[5:].strip()
                        if not data:
                            continue
                        yield ev_name, "[DONE]" if data == b"[DONE]" else json.loads(data)

                for ev in providers.normalize_stream(provider, raw_packets()):
                    if cancel.is_set():
                        return
                    if ev["type"] == "delta":
                        delta = ev["text"]
                        raw += delta
                        if len(raw) > 180000:
                            raise RuntimeError("本次回答超出了页面的长度上限。")
                        for record in parser.feed(delta):
                            previous_preview = None
                            if record.get("type") == "lookup":
                                if not emitted and requested is None:
                                    requested = record.get("names") or []
                            elif requested is None:
                                emitted = True
                                yield "item", record
                    elif ev["type"] == "completed":
                        completed = True
                        if isinstance(ev.get("input_tokens"), int):
                            yield "usage", ev["input_tokens"]
                        break
                    elif ev["type"] == "error":
                        raise RuntimeError("模型未完成这一轮生成。已收到的组件可以重试。")
        if not completed:
            return
        if evidence.calls or evidence.sources:
            yield "web_results", evidence.result(raw)
        if requested is None:
            if web_mode == "on" and not evidence.completed:
                raise RuntimeError(
                    "本次未收到服务商成功检索网页的记录，请重试联网搜索。"
                )
            linked = evidence.linked_text(raw)
            if emitted and linked != raw:
                yield (
                    "linked",
                    [
                        (original, revised)
                        for original, revised in zip(
                            Records().feed(raw), Records().feed(linked)
                        )
                        if encodable(revised)
                    ],
                )
            if (
                not emitted
                and raw.strip()
                and not raw.lstrip().startswith(("{", "[", "`"))
            ):
                yield "item", {"type": "intro", "text": linked.strip()}
            if parser.skipped or parser.buffer.strip().startswith("{"):
                yield "partial", None
            yield "complete", None
            if repair:
                return

            def retry(feedback):
                continuation = [
                    *turns,
                    {"role": "assistant", "content": raw},
                    {"role": "developer", "content": feedback},
                ]
                return _model_turn(
                    continuation,
                    names,
                    cancel,
                    api,
                    effort,
                    web_mode,
                    repair=True,
                    attachments=attachments,
                )

            return retry
        docs = catalog.expand(requested)
        if attempt + 1 == max_attempts:
            raise RuntimeError("这一轮未能完成组件选择，可以重试。")
        names = list(dict.fromkeys([*names, *docs]))
        requested_names = (
            [x[:75] for x in requested[:10] if isinstance(x, str)]
            if isinstance(requested, list)
            else []
        )
        result = "Lookup completed. Requested definitions are in the instructions. Continue the original user task now, starting with the intro and UI nodes."
        if not docs:
            result = (
                "No matching definitions. Available families and types: "
                + store.encode(catalog.GROUPS)
            )
        turns = [
            *turns,
            {
                "role": "assistant",
                "content": store.encode({"type": "lookup", "names": requested_names}),
            },
            {"role": "developer", "content": result},
        ]
        yield (
            "lookup",
            ", ".join(
                x
                for x in (requested if isinstance(requested, list) else [])
                if isinstance(x, str)
            )[:180],
        )


ACTION_FIELDS = {
    "set": ("target", "value"),
    "toggle": ("target",),
    "reset": (),
    "push": ("target", "item"),
    "remove": ("target",),
    "update": ("target", "patch"),
    "if": ("test", "then"),
    "copy": ("text",),
    "openUrl": ("url",),
    "send": ("message",),
    "toast": ("text",),
    "callTool": ("tool",),
    "openEntityDetail": ("refId",),
}


def safe_template(value):
    if isinstance(value, dict):
        return all(k not in store.UNSAFE and safe_template(v) for k, v in value.items())
    if isinstance(value, list):
        return all(map(safe_template, value))
    return True


def valid_actions(actions, count, depth=0, check_action=None):
    if depth > 6:
        return False
    sequence = actions if isinstance(actions, list) else [actions]
    for i, action in enumerate(sequence):
        count[0] += 1
        if not isinstance(action, dict) or count[0] > 64:
            return False
        op = action.get("op")
        if (
            not isinstance(op, str)
            or op not in ACTION_FIELDS
            or any(k not in action for k in ACTION_FIELDS[op])
        ):
            return False
        optional = {
            "remove": ("byId", "where"),
            "update": ("byId", "where"),
            "reset": ("targets",),
            "copy": ("notice",),
            "callTool": ("args", "slotId", "resultTarget", "statusTarget", "errorTarget", "confirmed"),
            "push": ("prepend",),
            "if": ("else",),
        }
        if action.keys() - {"op", *ACTION_FIELDS[op], *optional.get(op, ())}:
            return False
        if not safe_template(action):
            return False
        if op == "callTool":
            name = action["tool"]
            if (not isinstance(name, str) or not store.KEY.fullmatch(name) or name in store.UNSAFE
                    or not isinstance(action.get("args", {}), dict)
                    or not isinstance(action.get("confirmed", False), bool)):
                return False
            for field in ("resultTarget", "statusTarget", "errorTarget"):
                if field in action and not store.valid_name(action[field]):
                    return False
        for field in ("slotId", "refId"):
            if field in action and not (isinstance(action[field], str) and action[field].strip()):
                return False
        if op == "send" and i != len(sequence) - 1:
            return False
        if any(
            not isinstance(action[k], str)
            for k in ("message", "text", "notice")
            if k in action
        ):
            return False
        if "target" in action and not store.valid_name(action["target"]):
            return False
        if (
            op == "reset"
            and "targets" in action
            and not (
                isinstance(action["targets"], list)
                and all(map(store.valid_name, action["targets"]))
            )
        ):
            return False
        if op in ("remove", "update"):
            if ("byId" in action) == ("where" in action):
                return False
            if "where" in action:
                predicate = action["where"]
                if (
                    not isinstance(predicate, str)
                    or not predicate.strip()
                    or len(predicate) > 2000
                    or re.search(r"\b(?:__proto__|prototype|constructor)\b", predicate)
                ):
                    return False
        if op == "update" and not isinstance(action["patch"], dict):
            return False
        if op == "if" and not isinstance(action["test"], (str, bool)):
            return False
        if op == "if" and (
            not valid_actions(action["then"], count, depth + 1, check_action)
            or not valid_actions(action.get("else", []), count, depth + 1, check_action)
        ):
            return False
        if op == "openUrl":
            url = action["url"]
            if not isinstance(url, str) or not (
                re.fullmatch(r"\{\{.+?\}\}", url, re.DOTALL)
                or re.match(r"https?://[^/\s]+", url, re.IGNORECASE)
            ):
                return False
        if check_action is not None and not check_action(action):
            return False
    return True


LEGACY_EVENTS = {
    "chip-input": ["change"],
    "native-menu": ["change"],
}


def allowed_events(kind):
    if kind in catalog.FOCUSED:
        return catalog.FOCUSED[kind].get("events", [])
    return LEGACY_EVENTS.get(kind, [])


def lifecycle_error(props, keys=None, allowed_tools=()):
    """Check automatic actions structurally, and resolve references when verifying."""
    if not isinstance(props, dict) or props.keys() - {"onMount", "watches", "timers"}:
        return "props"

    def permitted(action):
        op = action["op"]
        if op in ("send", "openUrl", "copy"):
            return False
        if keys is None:
            return True
        targets = [action[k] for k in ("target", "resultTarget", "statusTarget", "errorTarget")
                   if k in action]
        if op == "reset":
            targets = action.get("targets", [])
        return (
            all(t in keys["writableKeys"] for t in targets)
            and (op != "callTool" or action["tool"] in allowed_tools)
        )

    def actions_ok(actions):
        return valid_actions(actions, [0], check_action=permitted)

    def bounded(value, low, high):
        return type(value) in (int, float) and low <= value <= high

    if "onMount" in props and not actions_ok(props["onMount"]):
        return "onMount"
    watches = props.get("watches", [])
    if not isinstance(watches, list) or len(watches) > 16:
        return "watches"
    for i, rule in enumerate(watches):
        field = f"watches[{i}]"
        if not isinstance(rule, dict) or rule.keys() - {"id", "key", "keys", "debounceMs", "maxPerSec", "do"}:
            return field
        if "id" in rule and not isinstance(rule["id"], str):
            return field + ".id"
        names = rule.get("keys", [])
        if not isinstance(names, list):
            return field + ".keys"
        if "key" in rule:
            names = [rule["key"], *names]
        if not names or not all(map(store.valid_name, names)):
            return field + ".keys"
        if keys and set(names) - keys["writableKeys"] - keys["computedKeys"]:
            return field + ".keys"
        if not bounded(rule.get("debounceMs", 0), 0, 5000):
            return field + ".debounceMs"
        if not bounded(rule.get("maxPerSec", 1), 1, 10):
            return field + ".maxPerSec"
        if not actions_ok(rule.get("do")):
            return field + ".do"
    timers = props.get("timers", [])
    if not isinstance(timers, list) or len(timers) > 8:
        return "timers"
    ids = set()
    for i, rule in enumerate(timers):
        field = f"timers[{i}]"
        if not isinstance(rule, dict) or rule.keys() - {"id", "intervalMs", "when", "persist", "do"}:
            return field
        ident = rule.get("id")
        if not store.valid_name(ident) or ident in ids:
            return field + ".id"
        ids.add(ident)
        if not bounded(rule.get("intervalMs"), 50, 60000):
            return field + ".intervalMs"
        if not isinstance(rule.get("when", True), (str, bool)):
            return field + ".when"
        if rule.get("persist", "onPause") not in ("onPause", "never", "always"):
            return field + ".persist"
        if not actions_ok(rule.get("do")):
            return field + ".do"
    return None


def normalize_control(kind, props, declared):
    """Return an invalid field, or commit the declaration after all checks pass."""
    if kind == "protocol" and (
        type(props.get("version")) is not int or props["version"] != 2
    ):
        return "version"
    if kind == "lifecycle":
        return lifecycle_error(props)
    names = []
    if kind == "state":
        values = store.state_values(props)
        if (
            not isinstance(values, dict)
            or not values
            or len(values) > 180
            or not all(map(store.valid_json, values.values()))
        ):
            return "values"
        names = list(values)
    elif kind == "computed":
        items = store.computed_items(props)
        if not isinstance(items, list) or not items:
            return "items"
        for item in items:
            if (
                not isinstance(item, dict)
                or not isinstance(item.get("expr"), str)
                or not item["expr"].strip()
            ):
                return "items"
            names.append(item.get("name"))
        props.pop("values", None)
        props["items"] = items
    elif kind == "each":
        if "index" in props and props["index"] == props.get("as"):
            return "index"
        for field in ("as", "source", "index"):
            if (field == "as" or field in props) and not store.valid_name(
                props.get(field)
            ):
                return field
        for field in ("in", "key"):
            if not isinstance(props.get(field), str) or not props[field].strip():
                return field
    elif kind == "sandbox-app":
        if not isinstance(props.get("html"), str):
            return "html"
        for field in ("css", "js"):
            if field in props and not isinstance(props[field], str):
                return field
        if "bind" in props and not store.valid_name(props["bind"]):
            return "bind"
        if "initialState" in props and not store.valid_json(props["initialState"]):
            return "initialState"
        if "capabilities" in props and (
            not isinstance(props["capabilities"], list)
            or any(not isinstance(c, str) for c in props["capabilities"])
        ):
            return "capabilities"
    if any(not store.valid_name(k) or k in declared for k in names) or len(
        names
    ) != len(set(names)):
        return "name"
    if "on" in props:
        on = props["on"]
        allowed = allowed_events(kind)
        if (
            not isinstance(on, dict)
            or not on
            or any(
                event not in allowed or not valid_actions(actions, [0])
                for event, actions in on.items()
            )
        ):
            return "on"
    declared.update(names)
    return None


def schema_warning(key, spec, props):
    if key not in props:
        return "缺少必填属性" if spec["required"] else None
    value = props[key]
    if spec["phase"] == "render" and isinstance(value, str) and "{{" in value:
        return None
    types = {
        "string": str,
        "number": (float, int),
        "boolean": bool,
        "array": list,
        "object": dict,
    }
    expected = types.get(spec["type"])
    if expected and (
        not isinstance(value, expected)
        or spec["type"] == "number"
        and isinstance(value, bool)
    ):
        return "属性类型不匹配"
    if "enum" in spec and value not in spec["enum"]:
        return "属性值不在枚举范围"
    if "min" in spec and not spec["min"] <= value <= spec["max"]:
        return "属性值超出范围"
    return None


def build_repair_feedback(diagnostics):
    fields = ("nodeId", "field", "message")
    issues = [
        {key: str(d.get(key, ""))[:200] for key in fields} for d in diagnostics[:8]
    ]
    return (
        "Regenerate the complete requested UI as parent-first NDJSON. "
        "Correct these validation errors and include a visible node:\n"
        + store.encode(issues)
    )


def generate(
    chat, mid, cancel, emit, api, effort="low", web_mode="auto", attachments=None
):
    started = time.monotonic()
    intro, nodes, events = "", [], []
    parents = {"root": 0}
    status, error, finished = "done", "", False
    ignored = 0
    declared, meta_ids, dynamic_ancestors = set(), set(), set()
    diagnostic_count = 0
    failed_meta_kinds = set()
    accepted_meta_kinds = set()

    def diagnostic(ident, field, message, severity="error"):
        nonlocal diagnostic_count
        if diagnostic_count < 24:
            diagnostic_count += 1
            detail = {
                "nodeId": ident if isinstance(ident, str) else "",
                "field": field,
                "message": message,
                "stage": "accept",
                "severity": severity,
            }
            note("diagnostic", message, **detail)
            emit("diagnostic", {**detail, "event": events[-1]})

    def note(kind, label, **details):
        events.append(
            {
                "kind": kind,
                "label": label,
                "ms": round(1000 * (time.monotonic() - started)),
                **details,
            }
        )

    def accept(item, preview=False):
        nonlocal intro, ignored
        if not encodable(item):
            if not preview:
                ignored += 1
            return None
        kind = item.get("type")
        if kind == "intro" and isinstance(item.get("text"), str):
            text = (intro + "\n\n" + item["text"]).strip()[:24000]
            if preview:
                return "preview", {"text": text}
            intro = text
            note("intro", "回答文字")
            return "intro", {"text": intro}
        parent = item.get("parent") or "root"
        ident = item.get("id")
        props = item.get("props", {})
        props_encoded = store.encode(props) if isinstance(props, dict) else ""
        props_too_large = (
            len(props_encoded.encode("utf-8")) > SANDBOX_MAX_PROPS_BYTES
            if kind == "sandbox-app"
            else len(props_encoded) > 24000
        )
        if (
            not isinstance(kind, str)
            or kind not in COMPONENTS
            or not isinstance(ident, str)
            or not KEY.fullmatch(ident)
            or ident in meta_ids
            or ident in parents
            or not isinstance(parent, str)
            or parent not in parents
            or parents[parent] >= 12
            or len(nodes) >= 240
            or not isinstance(props, dict)
            or props_too_large
        ):
            if not preview and kind not in ("done", "end"):
                ignored += 1
                bad_parent = not isinstance(parent, str) or parent not in parents
                diagnostic(
                    ident,
                    "parent" if bad_parent else "node",
                    "父节点未被接收，子节点已略过。"
                    if bad_parent
                    else "组件记录无效。",
                )
            return None
        props = dict(props)
        node = {"id": ident, "type": kind, "parent": parent, "props": props}
        if "when" in props or "when" in item:
            condition = props.pop("when", None)
            node["when"] = item.get("when", condition)
        if preview:
            if (
                meta_ids
                or kind in store.META
                or kind in ("each", "group", "sandbox-app")
                or "when" in node
                or "on" in props
                or parent in dynamic_ancestors
            ):
                return None
            return "preview", {"node": node}
        if kind in store.META and (
            item.get("parent") != "root" or len(parents) > 1 or "when" in node
        ):
            field = "parent"
        elif kind == "lifecycle" and kind in accepted_meta_kinds:
            field = "type"
        elif "when" in node and not isinstance(node["when"], (str, bool)):
            field = "when"
        else:
            field = normalize_control(kind, props, declared)
        if field:
            ignored += 1
            if kind in ("state", "computed"):
                failed_meta_kinds.add(kind)
            detail_msg = f"{kind} 的 {field} 无效，已略过。"
            if field == "name" and kind in ("state", "computed"):
                raw_names = (
                    list(store.state_values(props))
                    if kind == "state"
                    else [
                        it.get("name")
                        for it in (store.computed_items(props) or [])
                        if isinstance(it, dict)
                    ]
                )
                seen = set()
                bad = []
                for nm in raw_names:
                    if not store.valid_name(nm) or nm in declared or nm in seen:
                        bad.append(str(nm))
                    seen.add(nm)
                if bad:
                    detail_msg = (
                        f"{kind} 的 name（{', '.join(bad[:6])}）无效或重复，已略过。"
                    )
            diagnostic(ident, field, detail_msg)
            return None
        if kind in store.META:
            meta_ids.add(ident)
            accepted_meta_kinds.add(kind)
        else:
            parents[ident] = parents[parent] + 1
            if kind == "each" or "when" in node or parent in dynamic_ancestors:
                dynamic_ancestors.add(ident)
            for key, spec in catalog.FOCUSED.get(kind, {}).get("props", {}).items():
                warning = schema_warning(key, spec, props)
                if warning:
                    diagnostic(ident, key, f"{kind}.{key} {warning}。", "warning")
        nodes.append(node)
        note("node", kind)
        return "node", {"node": node}

    verify_report = None

    def trigger_repair(diagnostics, retry_fn, label="根据校验诊断自动修复"):
        nonlocal finished, ignored, intro, repaired, verify_report
        repaired = True
        verify_report = None
        failed_meta_kinds.clear()
        accepted_meta_kinds.clear()
        note("repair", label)
        finished, ignored, intro = False, 0, ""
        nodes.clear()
        parents.clear()
        parents["root"] = 0
        declared.clear()
        meta_ids.clear()
        dynamic_ancestors.clear()
        new_rev = store.reset_reply_for_repair(mid, events)
        emit("repair", {"event": events[-1], "revision": new_rev})
        emit("linked", {"text": intro, "nodes": [], "state": {}, "revision": new_rev})
        yield from retry_fn(build_repair_feedback(diagnostics))

    def rounds():
        nonlocal finished, ignored, intro, repaired, verify_report
        retry = yield from (
            model_records(
                chat, mid, cancel, api, effort, web_mode, attachments=attachments
            )
            if attachments
            else model_records(chat, mid, cancel, api, effort, web_mode)
        )
        diagnostics = [event for event in events if event["kind"] == "diagnostic"]
        if (
            finished
            and not cancel.is_set()
            and (len(parents) == 1 or bool(failed_meta_kinds - accepted_meta_kinds))
            and ignored
            and diagnostics
            and callable(retry)
        ):
            yield from trigger_repair(diagnostics, retry)
            return
        if finished and not cancel.is_set() and nodes and len(parents) > 1:
            report = verifier.verify_nodes(nodes, revision=store.get_revision(mid))
            if report["blocking"] and not repaired and callable(retry):
                yield from trigger_repair(
                    report["blocking"][:8], retry, label="根据运行校验自动修复"
                )
            else:
                verify_report = report

    repaired = False
    note("start", "请求模型", model=api.model, webMode=web_mode)
    try:
        for kind, value in rounds():
            if kind == "preview":
                out = accept(value, preview=True)
                if out:
                    emit(*out)
            elif kind == "item":
                out = accept(value)
                if out:
                    store.save_reply(mid, intro, nodes, events)
                    emit(out[0], {**out[1], "event": events[-1]})
            elif kind == "linked":
                # Resolve provider offsets only after the final content parts arrive.
                # Update the text of already accepted records; keep the saved component tree.
                parts = [
                    v["text"]
                    for _, v in value
                    if v.get("type") == "intro" and isinstance(v.get("text"), str)
                ]
                if parts:
                    intro = "\n\n".join(s.strip() for s in parts).strip()[:24000]
                accepted = {n["id"]: n for n in nodes}
                for original, revised in value:
                    ident = original.get("id")
                    node = accepted.get(ident) if isinstance(ident, str) else None
                    props = revised.get("props")
                    if (
                        node
                        and original.get("type") == node["type"]
                        and (original.get("parent") or "root") == node["parent"]
                        and original.get("props") == node["props"]
                        and isinstance(props, dict)
                        and isinstance(props.get("text"), str)
                    ):
                        node["props"]["text"] = props["text"]
                store.save_reply(mid, intro, nodes, events)
                emit("linked", {"text": intro, "nodes": nodes})
            elif kind in ("web_search", "web_results"):
                if kind == "web_search":
                    note(kind, "正在检索网页")
                else:
                    note(kind, "网页检索结果", **value)
                store.save_reply(mid, intro, nodes, events)
                emit(kind, {"event": events[-1]})
            elif kind == "complete":
                finished = True
            elif kind == "partial":
                ignored += 1
            elif kind == "usage":
                note("usage", f"模型输入 {value} token", tokens=value)
            elif kind == "lookup":
                note("lookup", "读取组件说明 · " + value)
                emit("lookup", {"event": events[-1]})
        if (
            finished
            and not cancel.is_set()
            and nodes
            and len(parents) > 1
            and verify_report is None
        ):
            verify_report = verifier.verify_nodes(
                nodes, revision=store.get_revision(mid)
            )
        if cancel.is_set():
            status = "stopped"
        elif not finished:
            status, error = "interrupted", "连接提前结束，可以重试这一轮。"
        elif (repaired or not intro) and len(parents) == 1:
            status, error = "error", "这一轮没有得到可显示的组件，可以重试。"
        if ignored and status == "done":
            error = "部分不完整或不支持的组件已略过。"
    except Exception as exc:
        if cancel.is_set():
            status = "stopped"
        else:
            status = "error"
            error = (
                str(exc)[:400]
                if isinstance(exc, RuntimeError)
                else "生成连接中断，可以重试。"
            )
    if verify_report is not None:
        note(
            "verify",
            f"Tier {verify_report['tier']} 校验{'通过' if verify_report['ok'] else '未通过'}",
            tier=verify_report["tier"],
            ok=verify_report["ok"],
            durationMs=verify_report["durationMs"],
            blockingCount=len(verify_report["blocking"]),
            warningCount=len(verify_report["warnings"]),
        )
        emit("verify", {"report": verify_report, "event": events[-1]})
    if nodes:
        note("fallback", "生成文字版")
        emit("fallback", {"text": description(nodes), "event": events[-1]})
    note(
        "finish",
        {
            "done": "生成完成",
            "stopped": "已停止",
            "interrupted": "连接中断",
            "error": "生成失败",
        }[status],
    )
    store.save_reply(mid, intro, nodes, events, status, error, verify=verify_report)
    emit(
        "finish",
        {
            "status": status,
            "error": error,
            "events": events,
            "revision": store.get_revision(mid),
            "verify": verify_report,
        },
    )
