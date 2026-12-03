import hashlib
import json
import math
import struct

ALLOWED_SANDBOX_CAPABILITIES = ("state", "resize")
SANDBOX_LITERAL_FIELDS = ("html", "css", "js", "initialState")
SANDBOX_MAX_PROPS_BYTES = 80000
_MAX_SAFE_INT = 9007199254740991


def _canonical_number(value):
    if type(value) is int and abs(value) > _MAX_SAFE_INT:
        return "i:" + str(value)
    fv = float(value)
    if not math.isfinite(fv):
        return "null"
    if fv == 0.0:
        fv = 0.0
    return "f64:" + struct.pack(">d", fv).hex()


def canonical_hash_input(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return _canonical_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonical_hash_input(item) for item in value) + "]"
    if isinstance(value, dict):
        parts = []
        for key in sorted(value.keys()):
            parts.append(
                json.dumps(str(key), ensure_ascii=False)
                + ":"
                + canonical_hash_input(value[key])
            )
        return "{" + ",".join(parts) + "}"
    return "null"


def canonical_json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sandbox_source_payload(node):
    props = node.get("props") if isinstance(node, dict) else {}
    if not isinstance(props, dict):
        props = {}
    return {
        "id": node.get("id", "") if isinstance(node, dict) else "",
        "bind": props.get("bind") if isinstance(props.get("bind"), str) else "",
        "capabilities": (
            list(props.get("capabilities"))
            if isinstance(props.get("capabilities"), list)
            else []
        ),
        "html": props.get("html") if isinstance(props.get("html"), str) else "",
        "css": props.get("css") if isinstance(props.get("css"), str) else "",
        "js": props.get("js") if isinstance(props.get("js"), str) else "",
        "initialState": props.get("initialState", None),
    }


def sandbox_source_hash(node):
    raw = canonical_hash_input(sandbox_source_payload(node)).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def collect_sandbox_hashes(nodes):
    hashes = {}
    for node in nodes or ():
        if isinstance(node, dict) and node.get("type") == "sandbox-app":
            ident = node.get("id")
            if isinstance(ident, str) and ident:
                hashes[ident] = sandbox_source_hash(node)
    return hashes


def can_run_sandbox_app(message, node):
    if not isinstance(message, dict) or not isinstance(node, dict):
        return {"allowed": False, "reason": "missing_report"}
    status = message.get("status")
    if status not in ("done", "example"):
        return {
            "allowed": False,
            "reason": "streaming" if status == "streaming" else "not_ready",
        }
    verify = message.get("verify")
    if not isinstance(verify, dict):
        return {"allowed": False, "reason": "missing_report"}
    msg_rev = message.get("revision")
    expected_rev = msg_rev if type(msg_rev) is int else 1
    if verify.get("revision") != expected_rev:
        return {"allowed": False, "reason": "revision_mismatch"}
    blocking = verify.get("blocking")
    if not verify.get("ok") or not isinstance(blocking, list) or len(blocking) > 0:
        return {"allowed": False, "reason": "blocking_errors"}
    coverage = verify.get("coverage")
    if not isinstance(coverage, dict):
        return {"allowed": False, "reason": "missing_report"}
    if coverage.get("static") != "pass" or coverage.get("sandboxCompile") != "pass":
        return {"allowed": False, "reason": "required_check_skipped"}
    if verify.get("hasDslDynamic") and coverage.get("defaultEval") != "pass":
        return {"allowed": False, "reason": "required_check_skipped"}
    hashes = verify.get("sourceHashes")
    node_id = node.get("id", "")
    if not isinstance(hashes, dict) or hashes.get(node_id) != sandbox_source_hash(node):
        return {"allowed": False, "reason": "source_mismatch"}
    return {"allowed": True, "reason": "verified"}
