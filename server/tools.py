"""Local host tools. Handlers take one validated argument dict and return JSON.

Only a trusted host confirmation event may set execute(..., confirmed=True).
Timeout bounds the caller's wait; handlers must bound their own side effects.
"""
import hashlib
import json
import math
import re
import secrets
import threading
import time
from concurrent.futures import Future, TimeoutError
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from .web_search import public_url

LIMIT = 65536
UNSAFE = {"__proto__", "prototype", "constructor"}
KINDS = {dict: "object", list: "array", str: "string", bool: "boolean",
         int: "integer", float: "number", type(None): "null"}


def validate_args(schema, value, depth=0):
    """Validate the supported JSON Schema subset, including unconstrained children."""
    kind = KINDS.get(type(value))
    expected = schema.get("type", kind)
    if not kind or depth > 24 or (kind != expected and (kind, expected) != ("integer", "number")):
        raise ValueError("type")
    if "enum" in schema and not any(type(x) is type(value) and x == value for x in schema["enum"]):
        raise ValueError("enum")
    if kind == "object":
        props = schema.get("properties", {})
        extra = schema.get("additionalProperties", "properties" not in schema)
        if len(value) > 512 or not set(schema.get("required", ())) <= value.keys():
            raise ValueError("fields")
        for key, item in value.items():
            if type(key) is not str or key in UNSAFE or (key not in props and extra is False):
                raise ValueError("field")
            validate_args(props.get(key, extra if isinstance(extra, dict) else {}), item, depth + 1)
    elif kind == "array":
        if not schema.get("minItems", 0) <= len(value) <= schema.get("maxItems", 4096):
            raise ValueError("array length")
        for item in value:
            validate_args(schema.get("items", {}), item, depth + 1)
    elif kind == "string":
        if not schema.get("minLength", 0) <= len(value) <= schema.get("maxLength", LIMIT):
            raise ValueError("string length")
    elif kind in ("integer", "number"):
        if not math.isfinite(value) or not schema.get("minimum", -math.inf) <= value <= schema.get("maximum", math.inf):
            raise ValueError("number")


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    parameters: dict
    permission: str
    timeout_s: float
    handler: Callable


class ToolRegistry:
    def __init__(self):
        self._specs = {}

    def register(self, spec):
        if (not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]{0,63}", spec.name)
                or spec.name in self._specs or spec.name in UNSAFE
                or spec.permission not in {"auto", "confirm", "denied"}
                or not callable(spec.handler) or spec.parameters.get("type") != "object"
                or not math.isfinite(spec.timeout_s) or spec.timeout_s <= 0):
            raise ValueError("Invalid or duplicate tool specification")
        self._specs[spec.name] = spec

    def get(self, name):
        return self._specs[name]

    def describe_for_model(self, names=None, *, text=False):
        declarations = [
            {"type": "function", "function": {"name": s.name, "description": s.description,
                                               "parameters": deepcopy(s.parameters)}}
            for s in self._specs.values() if names is None or s.name in names
        ]
        return "\n".join(json.dumps(d["function"], ensure_ascii=False) for d in declarations) if text else declarations


class PermissionManager:
    @staticmethod
    def check(spec, confirmed):
        if spec.permission == "denied":
            return {"status": "error", "error": "permission_denied"}
        if spec.permission == "confirm" and confirmed is not True:
            return {"status": "confirmation_required", "confirmationToken": secrets.token_urlsafe(24),
                    "summary": spec.description}
        return {}


def clean(value):
    validate_args({}, value)
    return _clean(value)


def _clean(value):
    if isinstance(value, list):
        return [_clean(item) for item in value]
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            normalized = key.lower().replace("_", "").replace("-", "")
            if normalized in {"apikey", "password", "secret", "token", "authorization", "accesstoken"}:
                continue
            result[key] = public_url(item) if normalized in {"url", "href"} else _clean(item)
        return result
    return value


class EntityRef:
    fields = {"WebRef": ("title", "snippet", "domain", "url"),
              "BusinessRef": ("name", "address", "rating", "phone"),
              "FileRef": ("name", "mime", "size", "excerpt")}

    @classmethod
    def normalize(cls, item):
        kind = item.get("type", "RecordRef")
        if kind == "RecordRef":
            result = {"record": item.get("record", {})}
            if not isinstance(result["record"], dict):
                raise ValueError("Invalid record entity")
        else:
            result = {key: item[key] for key in cls.fields[kind] if key in item}
            for key, value in result.items():
                if key == "size":
                    valid = type(value) is int and value >= 0
                elif key == "rating":
                    valid = type(value) in (float, int)
                else:
                    valid = isinstance(value, str)
                if not valid:
                    raise ValueError("Invalid entity field")
            if kind == "WebRef":
                if not result.get("url"):
                    raise ValueError("Invalid web entity")
                result["domain"] = urlsplit(result["url"]).hostname
        result["type"] = kind
        identity = json.dumps(result, sort_keys=True, separators=(",", ":")).encode()
        result["refId"] = "entity_" + hashlib.sha256(identity).hexdigest()[:32]
        return result


class ResultAdapter:
    @staticmethod
    def adapt(value):
        value = clean(value)
        if not isinstance(value, dict) or not any(k in value for k in ("entities", "sources", "data")):
            value = {"data": value}
        return {"data": value.get("data"), "entities": [EntityRef.normalize(e) for e in value.get("entities", [])],
                "sources": [s for s in value.get("sources", []) if s.get("url")]}


def adapt_web_search_result(web_result):
    sources = [s for s in web_result["sources"] if public_url(s.get("url"))]
    return ResultAdapter.adapt({"data": {"completed": web_result["completed"]}, "sources": sources,
                                "entities": [dict(s, type="WebRef") for s in sources]})


def _zone(name):
    if name in ("UTC", "Z"):
        return timezone.utc
    if re.fullmatch(r"[+-](?:[01]\d|2[0-3]):[0-5]\d", name):
        offset = timedelta(hours=int(name[1:3]), minutes=int(name[4:]))
        return timezone(offset if name[0] == "+" else -offset)
    return ZoneInfo(name)


def clock_convert(args):
    if "timestamp" in args and "iso" in args:
        raise ValueError("Specify one instant")
    if "iso" in args:
        dt = datetime.fromisoformat(args["iso"].replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_zone(args.get("from_zone", "UTC")))
    else:
        dt = datetime.fromtimestamp(args.get("timestamp", time.time()), timezone.utc)
    local = dt.astimezone(_zone(args.get("to_zone", "UTC")))
    return {"iso": local.isoformat(), "timestamp": local.timestamp()}


UNITS = {
    "length": {"m": 1, "km": 1000, "cm": .01, "mm": .001, "ft": .3048, "in": .0254},
    "mass": {"kg": 1, "g": .001, "lb": .45359237},
    "data": {"B": 1, "KB": 1000, "MB": 10**6, "GB": 10**9,
             "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3},
    "speed": {"m/s": 1, "km/h": 1/3.6, "mph": .44704},
}
TEMPERATURE = {"C": (1, 0), "F": (5/9, 32), "K": (1, 273.15)}


def unit_convert(args):
    value, src, dest = args["value"], args["from"], args["to"]
    if src in TEMPERATURE and dest in TEMPERATURE:
        scale, zero = TEMPERATURE[src]
        target, offset = TEMPERATURE[dest]
        result = (value - zero) * scale / target + offset
    else:
        units = next(g for g in UNITS.values() if src in g and dest in g)
        result = value * units[src] / units[dest]
    return {"value": result, "unit": dest}


def dataset_query(args):
    filters = args.get("where", {})
    rows = [r for r in args["records"] if all(k in r and type(r[k]) is type(v) and r[k] == v
                                               for k, v in filters.items())]
    groups = {}
    group_key, field = args.get("groupBy"), args.get("field")
    if group_key is None:
        groups["null"] = rows
    else:
        for row in rows:
            key = json.dumps(row.get(group_key), sort_keys=True)
            groups.setdefault(key, []).append(row)
    summary = []
    for key, members in groups.items():
        stats = {"count": len(members)}
        if group_key is not None:
            stats["group"] = json.loads(key)
        if field:
            numbers = [r[field] for r in members if type(r.get(field)) in (int, float)]
            stats.update(sum=sum(numbers), min=min(numbers, default=None), max=max(numbers, default=None),
                         mean=sum(numbers)/len(numbers) if numbers else None)
        summary.append(stats)
    return {"data": {"matched": len(rows), "summary": summary},
            "entities": [{"type": "RecordRef", "record": r} for r in rows]}


def create_default_registry():
    registry = ToolRegistry()
    string = {"type": "string", "maxLength": 128}
    number = {"type": "number"}
    unit = {"type": "string", "enum": [*TEMPERATURE, *(u for g in UNITS.values() for u in g)]}
    for handler, description, props, required in [
        (clock_convert, "Convert ISO time or Unix seconds between IANA zones or ±HH:MM. Defaults to now in UTC.",
         {"iso": string, "timestamp": number, "from_zone": string, "to_zone": string}, []),
        (unit_convert, "Convert between compatible units.", {"value": number, "from": unit, "to": unit},
         ["value", "from", "to"]),
        (dataset_query, "Filter records by exact where fields, group by groupBy, summarize numeric field.",
         {"records": {"type": "array", "maxItems": 512, "items": {"type": "object"}},
          "where": {"type": "object"}, "groupBy": string, "field": string}, ["records"]),
    ]:
        schema = {"type": "object", "properties": props, "required": required, "additionalProperties": False}
        registry.register(ToolSpec(handler.__name__, description, schema, "auto", 3, handler))
    return registry


class ToolExecutor:
    def __init__(self, registry=None):
        self.registry = registry or create_default_registry()
        self.capacity = threading.BoundedSemaphore(8)

    def execute(self, name, args, *, confirmed=False, timeout_s=None):
        start = time.monotonic()
        reply = {"ok": False, "status": "error", "tool": "", "data": None, "entities": [], "sources": []}

        def finish(**fields):
            result = dict(reply, **fields, durationMs=int((time.monotonic() - start) * 1000))
            if len(json.dumps(result).encode()) > LIMIT:
                return dict(reply, error="result_too_large", durationMs=result["durationMs"])
            return result

        try:
            spec = self.registry.get(name)
        except (KeyError, TypeError):
            return finish(error="unknown_tool")
        reply["tool"] = spec.name
        try:
            validate_args(spec.parameters, args)
            if len(json.dumps(args).encode()) > 4 * LIMIT:
                return finish(error="invalid_arguments")
            args = deepcopy(args)
            timeout = spec.timeout_s if timeout_s is None else min(float(timeout_s), spec.timeout_s)
            if not math.isfinite(timeout) or timeout <= 0:
                return finish(error="invalid_timeout")
        except (ValueError, TypeError, OverflowError, RecursionError):
            return finish(error="invalid_arguments")
        gate = PermissionManager.check(spec, confirmed)
        if gate:
            return finish(**gate)
        if not self.capacity.acquire(blocking=False):
            return finish(error="busy")
        future = Future()

        def run():
            try:
                future.set_result(finish(ok=True, status="success", **ResultAdapter.adapt(spec.handler(args))))
            except Exception:
                future.set_result(finish(error="tool_failed"))
            finally:
                self.capacity.release()

        try:
            threading.Thread(target=run, daemon=True).start()
        except RuntimeError:
            self.capacity.release()
            return finish(error="busy")
        try:
            return future.result(timeout=timeout)
        except TimeoutError:
            return finish(error="timeout")
