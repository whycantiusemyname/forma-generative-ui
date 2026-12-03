import json
import math
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager

from .config import OPENAI_MODEL
from .examples import EXAMPLES
from .reading import description

FILE = None


def ident():
    return uuid.uuid4().hex


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


@contextmanager
def db():
    conn = sqlite3.connect(FILE, timeout=12)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


class StaleRevisionError(ValueError):
    def __init__(self, current_revision):
        super().__init__("内容已更新，旧状态修改已忽略。")
        self.current_revision = current_revision


_PRESET_VERIFY_CACHE = {}


def _preset_verify_json(preset):
    if isinstance(preset.get("verify"), dict):
        return encode(preset["verify"])
    nodes = preset.get("nodes") or []
    if not any(isinstance(n, dict) and n.get("type") == "sandbox-app" for n in nodes):
        return ""
    key = preset.get("key") or encode(nodes)
    cached = _PRESET_VERIFY_CACHE.get(key)
    if cached is not None:
        return cached
    from . import verifier

    report = verifier.verify_nodes(nodes, revision=1)
    encoded = encode(report) if isinstance(report, dict) else ""
    _PRESET_VERIFY_CACHE[key] = encoded
    return encoded


def init(path):
    global FILE
    FILE = path
    path.parent.mkdir(parents=True, exist_ok=True)
    with db() as c:
        c.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS chats(
          id TEXT PRIMARY KEY, title TEXT NOT NULL, preset TEXT UNIQUE, updated REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS messages(
          seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, chat TEXT NOT NULL REFERENCES chats(id),
          role TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', nodes TEXT NOT NULL DEFAULT '[]',
          state TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL, events TEXT NOT NULL DEFAULT '[]',
          error TEXT NOT NULL DEFAULT '', created REAL NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1, verify TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS message_views(
          message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
          nodes TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS messages_by_chat ON messages(chat,seq);
        CREATE UNIQUE INDEX IF NOT EXISTS one_stream ON messages(chat) WHERE status='streaming';
        """)
        cols = {row["name"] for row in c.execute("PRAGMA table_info(messages)")}
        if "revision" not in cols:
            c.execute(
                "ALTER TABLE messages ADD COLUMN revision INTEGER NOT NULL DEFAULT 1"
            )
        if "verify" not in cols:
            c.execute(
                "ALTER TABLE messages ADD COLUMN verify TEXT NOT NULL DEFAULT ''"
            )
        c.execute(
            "UPDATE messages SET status='interrupted',error='上一次生成随服务退出而中断。' WHERE status='streaming'"
        )
        for key in ("wave", "gray", "bell"):
            seed(c, key)
        # Preset descriptions ship with the renderer; keep saved controls and follow-up turns.
        for row in c.execute(
            "SELECT id,preset FROM chats WHERE preset IS NOT NULL"
        ).fetchall():
            preset = EXAMPLES.get(row["preset"])
            if preset:
                data = encode(preset["nodes"])
                verify_json = _preset_verify_json(preset)
                c.execute(
                    "UPDATE messages SET text=?,nodes=?,verify=? WHERE chat=? AND status='example' AND (nodes<>? OR text<>? OR verify<>?)",
                    (preset["intro"], data, verify_json, row["id"], data, preset["intro"], verify_json),
                )


def seed(c, key):
    existing = c.execute("SELECT id FROM chats WHERE preset=?", (key,)).fetchone()
    if existing:
        return existing["id"]
    e = EXAMPLES[key]
    chat = "example-" + key
    ts = time.time()
    verify_json = _preset_verify_json(e)
    c.execute("INSERT INTO chats VALUES(?,?,?,?)", (chat, e["title"], key, ts))
    c.execute(
        "INSERT INTO messages(id,chat,role,text,status,created) VALUES(?,?,?,?,?,?)",
        (ident(), chat, "user", e["prompt"], "done", ts),
    )
    c.execute(
        "INSERT INTO messages(id,chat,role,text,nodes,status,created,revision,verify) VALUES(?,?,?,?,?,?,?,1,?)",
        (ident(), chat, "assistant", e["intro"], encode(e["nodes"]), "example", ts, verify_json),
    )
    return chat


def open_example(key):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        return seed(c, key)


def list_chats():
    with db() as c:
        return [dict(r) for r in c.execute("SELECT * FROM chats ORDER BY updated DESC")]


def message(r):
    out = dict(r)
    for key in ("nodes", "state", "events"):
        out[key] = json.loads(out[key])
    raw_verify = out.get("verify")
    out["verify"] = json.loads(raw_verify) if raw_verify else None
    out["revision"] = out.get("revision") if type(out.get("revision")) is int else 1
    if out["role"] == "assistant" and out["status"] != "example":
        start = next((e for e in out["events"] if e["kind"] == "start"), {})
        out["model"] = start.get("model") or (
            OPENAI_MODEL if out["status"] != "streaming" else None
        )
    out["protocolVersion"] = detect_protocol_version(out["nodes"])
    display = out.pop("display_nodes", None)
    if display is not None:
        out["displayNodes"] = json.loads(display)
    out["fallback"] = description(out.get("displayNodes", out["nodes"]))
    out.pop("seq", None)
    return out


def recent_messages(chat, exclude_mid=None, limit=12):
    with db() as c:
        rows = c.execute(
            """SELECT m.*, v.nodes AS display_nodes FROM messages AS m
               LEFT JOIN message_views AS v ON v.message_id=m.id
               WHERE m.chat=? AND (? IS NULL OR m.id<>?)
               ORDER BY m.seq DESC LIMIT ?""",
            (chat, exclude_mid, exclude_mid, limit),
        ).fetchall()
    return [message(r) for r in reversed(rows)]


def get_revision(mid):
    if not FILE:
        return 1
    try:
        with db() as c:
            row = c.execute("SELECT revision FROM messages WHERE id=?", (mid,)).fetchone()
            return row["revision"] if row else 1
    except sqlite3.OperationalError:
        return 1


def chat_detail(chat):
    with db() as c:
        row = c.execute("SELECT * FROM chats WHERE id=?", (chat,)).fetchone()
        if not row:
            return None
        return {
            **dict(row),
            "messages": [
                message(r)
                for r in c.execute(
                    """SELECT m.*, v.nodes AS display_nodes FROM messages AS m
                       LEFT JOIN message_views AS v ON v.message_id=m.id
                       WHERE m.chat=? ORDER BY m.seq""",
                    (chat,),
                )
            ],
        }


def start_turn(chat, prompt, request_id, retry):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        existing = c.execute(
            "SELECT * FROM messages WHERE id=?", (request_id,)
        ).fetchone()
        if existing and not retry:
            if existing["role"] != "assistant" or (chat and existing["chat"] != chat):
                raise ValueError("请求标识已被使用。")
            return existing["chat"], existing["id"], True
        if (
            chat
            and not c.execute("SELECT id FROM chats WHERE id=?", (chat,)).fetchone()
        ):
            raise ValueError("找不到这个对话。")
        if (
            chat
            and c.execute(
                "SELECT id FROM messages WHERE chat=? AND status='streaming'", (chat,)
            ).fetchone()
        ):
            raise ValueError("这条对话正在生成回答。")
        ts = time.time()
        if retry:
            last = c.execute(
                "SELECT id,status FROM messages WHERE chat=? ORDER BY seq DESC LIMIT 1",
                (chat,),
            ).fetchone()
            if (
                not last
                or last["id"] != retry
                or last["status"] not in ("error", "interrupted", "stopped")
            ):
                raise ValueError("只能重试最后一次未完成的回答。")
            c.execute(
                "UPDATE messages SET text='',nodes='[]',events='[]',state='{}',verify='',error='',revision=revision+1,status='streaming',created=? WHERE id=?",
                (ts, retry),
            )
            c.execute("DELETE FROM message_views WHERE message_id=?", (retry,))
            return chat, retry, False
        if not chat:
            chat = ident()
            first_sentence = re.split(r"[。！？\n]", prompt.strip(), maxsplit=1)[0]
            title = " ".join((first_sentence or prompt).split())[:27]
            c.execute("INSERT INTO chats VALUES(?,?,NULL,?)", (chat, title, ts))
        c.execute(
            "INSERT INTO messages(id,chat,role,text,status,created) VALUES(?,?,?,?,?,?)",
            (ident(), chat, "user", prompt, "done", ts),
        )
        c.execute(
            "INSERT INTO messages(id,chat,role,status,created) VALUES(?,?,?,?,?)",
            (request_id, chat, "assistant", "streaming", ts),
        )
        c.execute("UPDATE chats SET updated=? WHERE id=?", (ts, chat))
        return chat, request_id, False


def reset_reply_for_repair(mid, events):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        c.execute(
            "UPDATE messages SET text='',nodes='[]',state='{}',verify='',events=?,revision=revision+1 WHERE id=?",
            (encode(events), mid),
        )
        c.execute("DELETE FROM message_views WHERE message_id=?", (mid,))
        row = c.execute("SELECT revision FROM messages WHERE id=?", (mid,)).fetchone()
        return row["revision"] if row else 1


def save_reply(mid, intro, nodes, events, status="streaming", error="", verify=None):
    with db() as c:
        if verify is None:
            c.execute(
                "UPDATE messages SET text=?,nodes=?,events=?,status=?,error=? WHERE id=?",
                (intro, encode(nodes), encode(events), status, error, mid),
            )
        else:
            verify_text = encode(verify) if isinstance(verify, dict) else ""
            c.execute(
                "UPDATE messages SET text=?,nodes=?,events=?,status=?,error=?,verify=? WHERE id=?",
                (intro, encode(nodes), encode(events), status, error, verify_text, mid),
            )


def valid_activity_state(value):
    if not isinstance(value, dict):
        return False
    if value.keys() in ({"remainingMs"}, {"deadlineMs"}):
        number = next(iter(value.values()))
        maximum = 86400000 if "remainingMs" in value else 8640000000000000
        return type(number) is int and 0 <= number <= maximum
    if value.keys() != {"rows", "filter"} or value["filter"] not in (
        "all",
        "open",
        "done",
    ):
        return False
    rows = value["rows"]
    if not isinstance(rows, list) or len(rows) > 64:
        return False
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"id", "text", "done"}:
            return False
        ident, text = row["id"], row["text"]
        if (
            not isinstance(ident, str)
            or not re.fullmatch(r"[\w-]{1,64}", ident)
            or ident in seen
            or not isinstance(text, str)
            or not 1 <= len(text) <= 160
            or type(row["done"]) is not bool
        ):
            return False
        seen.add(ident)
    return True


META = {"protocol", "state", "computed", "lifecycle"}
UNSAFE = {"__proto__", "constructor", "prototype"}
RESERVED = UNSAFE | {"pi", "PI", "e", "$value", "$index"}
KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_-]{0,63}")


def valid_name(key):
    return isinstance(key, str) and KEY.fullmatch(key) and key not in RESERVED


def detect_protocol_version(nodes):
    for node in nodes:
        props = node.get("props", {})
        kind = node.get("type")
        if (
            kind in ("state", "computed", "lifecycle", "each", "group", "sandbox-app")
            or kind == "protocol"
            and props.get("version") == 2
            or "when" in node
            or "when" in props
            or "on" in props
        ):
            return 2
    return 1


def valid_json(value, depth=0):
    if depth > 6:
        return False
    if isinstance(value, list):
        return len(value) <= 200 and all(valid_json(v, depth + 1) for v in value)
    if isinstance(value, dict):
        return len(value) <= 64 and all(
            isinstance(k, str)
            and len(k) <= 128
            and k not in UNSAFE
            and valid_json(v, depth + 1)
            for k, v in value.items()
        )
    if isinstance(value, str):
        return len(value) <= 4000
    return value is None or isinstance(value, (int, float)) and finite(value)


def finite(value):
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def state_values(props):
    if "values" in props:
        return props["values"]
    if isinstance(props.get("name"), str) and "initial" in props:
        return {props["name"]: props["initial"]}
    return {}


def computed_items(props):
    if "items" in props:
        return props["items"]
    values = props.get("values")
    if isinstance(values, dict):
        return [{"name": k, "expr": v} for k, v in values.items()]
    return []


def valid_plot_point(value):
    return (
        isinstance(value, dict)
        and value.keys() == {"x", "y"}
        and all(
            type(value[axis]) in (int, float)
            and finite(value[axis])
            and 0 <= value[axis] <= 100
            for axis in ("x", "y")
        )
    )


def state_key_sets(nodes):
    v2 = detect_protocol_version(nodes) == 2
    activities, plot_points, writable, computed = {}, set(), set(), set()
    pending_computed = []
    seen_visual = set()
    visual_started = False
    for node in nodes:
        if not isinstance(node, dict):
            continue
        kind = node.get("type")
        p = node.get("props") if isinstance(node.get("props"), dict) else {}
        parent = node.get("parent") or "root"
        ident = node.get("id")
        if kind in META:
            if visual_started or parent != "root":
                continue
            if kind == "state":
                for k in state_values(p):
                    if valid_name(k):
                        writable.add(k)
            elif kind == "computed":
                pending_computed.extend(computed_items(p))
            continue
        visual_started = True
        if (v2 and ident in seen_visual) or (parent != "root" and parent not in seen_visual):
            continue
        if isinstance(ident, str):
            seen_visual.add(ident)
        bind = p.get("bind")
        activity = kind == "countdown" or (kind == "list" and p.get("editable") is True)
        if activity:
            a_key = bind if isinstance(bind, str) and bind else ident
            if valid_name(a_key):
                activities[a_key] = kind
        else:
            if valid_name(bind):
                writable.add(bind)
            if kind == "plot-surface":
                point_key = bind if isinstance(bind, str) else (None if v2 else ident)
                if valid_name(point_key):
                    plot_points.add(point_key)
                    writable.add(point_key)
                for axis_bind in (p.get("xBind"), p.get("yBind")):
                    if valid_name(axis_bind):
                        writable.add(axis_bind)
    for k in activities:
        writable.discard(k)
    for item in pending_computed:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        if (
            valid_name(name)
            and name not in writable
            and name not in activities
            and name not in computed
        ):
            computed.add(name)
    persistable = (writable | set(activities)) - computed
    return {
        "version": 2 if v2 else 1,
        "writableKeys": writable - computed,
        "activityKeys": activities,
        "persistableKeys": persistable,
        "computedKeys": computed,
        "plotPoints": plot_points,
    }


def validate_changes(nodes, changes):
    keys_info = state_key_sets(nodes)
    v2 = keys_info["version"] == 2
    if not isinstance(changes, dict) or len(changes) > (180 if v2 else 160):
        raise ValueError("状态格式不正确。")
    activities = keys_info["activityKeys"]
    plot_points = keys_info["plotPoints"]
    persistable = keys_info["persistableKeys"]
    computed = keys_info["computedKeys"]
    for key, value in changes.items():
        if not isinstance(key, str) or not KEY.fullmatch(key) or key in UNSAFE:
            raise ValueError("状态名不正确。")
        if v2 and (key not in persistable or key in computed or key in RESERVED):
            raise ValueError("状态未声明或只读。")
        if key in activities:
            valid = valid_activity_state(value) and (
                ("rows" in value) == (activities[key] == "list")
            )
        elif key in plot_points:
            valid = valid_plot_point(value) or (v2 and valid_json(value))
        elif v2:
            valid = valid_json(value)
        else:
            valid = (
                isinstance(value, str)
                and len(value) <= 3000
                or isinstance(value, (int, float))
                and finite(value)
                or isinstance(value, list)
                and len(value) <= 32
                and all(isinstance(v, str) and len(v) <= 80 for v in value)
            )
        if not valid:
            raise ValueError("状态值不正确。")
    return v2


def change_state(mid, changes, expected_revision=None):
    if expected_revision is not None and (
        type(expected_revision) is not int or expected_revision < 1
    ):
        raise ValueError("版本参数不正确。")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute(
            "SELECT state,role,nodes,revision FROM messages WHERE id=?", (mid,)
        ).fetchone()
        if not row or row["role"] != "assistant":
            raise KeyError(mid)
        current_revision = row["revision"] if type(row["revision"]) is int else 1
        if expected_revision is not None and expected_revision != current_revision:
            raise StaleRevisionError(current_revision)
        state = json.loads(row["state"])
        v2 = validate_changes(json.loads(row["nodes"]), changes)
        state.update(changes)
        if len(state) > 180:
            raise ValueError("该回答的状态项过多。")
        data = encode(state)
        if v2 and len(data.encode("utf-8")) > 128000:
            raise ValueError("状态内容过长。")
        c.execute("UPDATE messages SET state=? WHERE id=?", (data, mid))
        return state
