"""Paired streaming bake-off. All tasks use the same small component/action catalog.

Offline runs exercise the scorer, not a model. Latency is time to the first
locally schema-valid visual element, before checking whole-tree reachability.
The JSON Spec arm uses a root/elements graph and the same expression/action
semantics as Forma. It is a benchmark profile, not an upstream SDK validator.
"""

import argparse
import json
import re
import subprocess
import sys
import time
from pathlib import Path
from statistics import mean
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server.config import load_config

FORM = "Forma NDJSON v2"
SPEC = "json-render style"
TASKS = {
    "card": "Show a card titled Weather with text Sunny.",
    "form": "Create a form with boolean state extra=false. A toggle updates extra. "
    "Only when extra is true show an input editing state note. Submit sends the note.",
    "list": "Build an editable list with rows [{id:a,name:Alpha},{id:b,name:Beta}], search input q and derived visible "
    "filtering rows by name using q. Repeat visible, keyed by row.id; edit names by id.",
    "revise": "Keep the previous Weather card and Sunny text. Add a button that toggles "
    "boolean state details and a conditional text Forecast shown when details is true.",
}
FIELDS = {
    "card": ["title"],
    "text": ["text"],
    "form": [],
    "input": ["label", "value"],
    "toggle": ["label", "value"],
    "button": ["label"],
    "each": ["in", "as", "key", "source"],
}
META = {"protocol", "state", "computed"}


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def node(i, kind, parent="root", **props):
    return dict(id=i, type=kind, parent=parent, props=props)


def edit(key):
    return {"change": {"op": "set", "target": key, "value": "{{$value}}"}}


def sample(task):
    head = [node("proto", "protocol", version=2)]
    weather = [
        node("weather", "card", title="Weather"),
        node("sky", "text", "weather", text="Sunny"),
    ]
    if task == "card":
        return head + weather
    if task == "revise":
        return (
            head
            + [node("vars", "state", values={"details": False})]
            + weather
            + [
                node(
                    "more",
                    "button",
                    "weather",
                    label="Details",
                    on={"click": {"op": "toggle", "target": "details"}},
                ),
                dict(
                    node("forecast", "text", "weather", text="Forecast"),
                    when="{{details}}",
                ),
            ]
        )
    if task == "form":
        return head + [
            node("vars", "state", values={"extra": False, "note": ""}),
            node("form1", "form", on={"submit": {"op": "send", "message": "{{note}}"}}),
            node(
                "switch",
                "toggle",
                "form1",
                label="Extra",
                value="{{extra}}",
                on=edit("extra"),
            ),
            dict(
                node(
                    "note1",
                    "input",
                    "form1",
                    label="Note",
                    value="{{note}}",
                    on=edit("note"),
                ),
                when="{{extra}}",
            ),
            node("send", "button", "form1", label="Send", submit=True),
        ]
    return head + [
        node(
            "vars",
            "state",
            values={
                "q": "",
                "rows": [{"id": "a", "name": "Alpha"}, {"id": "b", "name": "Beta"}],
            },
        ),
        node(
            "calc",
            "computed",
            items=[
                {"name": "visible", "expr": "{{filter(rows, r => contains(r.name,q))}}"}
            ],
        ),
        node("people", "card", title="People"),
        node("search", "input", "people", label="Search", value="{{q}}", on=edit("q")),
        node(
            "loop",
            "each",
            "people",
            **{"in": "{{visible}}", "as": "row", "key": "{{row.id}}", "source": "rows"},
        ),
        node(
            "name",
            "input",
            "loop",
            label="Name",
            value="{{row.name}}",
            on={
                "change": {
                    "op": "update",
                    "target": "rows",
                    "byId": "{{row.id}}",
                    "patch": {"name": "{{$value}}"},
                }
            },
        ),
    ]


def encode(nodes, protocol):
    if protocol == FORM:
        return "\n".join(map(dump, nodes))
    spec = {"root": None, "elements": {}}
    for n in nodes:
        kind, props = n["type"], n["props"]
        if kind == "protocol":
            continue
        if kind in ("state", "computed"):
            spec[kind] = props["values" if kind == "state" else "items"]
            continue
        el = {k: v for k, v in n.items() if k in ("type", "props", "when")}
        spec["elements"][n["id"]] = dict(el, children=[])
        if n["parent"] == "root":
            spec["root"] = n["id"]
        else:
            spec["elements"][n["parent"]]["children"].append(n["id"])
    return dump(spec)


def require(condition):
    if not condition:
        raise ValueError("profile schema mismatch")


def visual(n):
    p = n["props"]
    require(isinstance(p, dict) and n["type"] in FIELDS)
    require(all(isinstance(p.get(k), str) for k in FIELDS[n["type"]]))
    require("when" not in n or isinstance(n["when"], str))
    on = p.get("on", {})
    require(isinstance(on, dict))
    for event, action in on.items():
        require(event in ("click", "change", "submit") and isinstance(action, dict))
        op = action.get("op")
        fields = {
            "set": ["target", "value"],
            "toggle": ["target"],
            "update": ["target", "byId", "patch"],
            "send": ["message"],
        }
        require(op in fields and all(k in action for k in fields[op]))
        if op == "send":
            require(isinstance(action["message"], str))
        else:
            require(isinstance(action["target"], str))
        if op == "update":
            require(isinstance(action["patch"], dict))


def decode(raw, protocol):
    if protocol == FORM:
        records = [json.loads(line) for line in raw.splitlines() if line.strip()]
        require(
            records
            and records[0].get("type") == "protocol"
            and records[0]["props"]["version"] == 2
        )
    else:
        spec = json.loads(raw)
        elements = spec["elements"]
        require(isinstance(elements, dict))
        records = []
        for key, field in (("state", "values"), ("computed", "items")):
            if key in spec:
                records.append(node("meta_" + key, key, **{field: spec[key]}))
        todo = [(spec["root"], "root")]
        seen = set()
        while todo:
            ident, parent = todo.pop()
            require(ident not in seen)
            seen.add(ident)
            el = elements[ident]
            require(el["type"] in FIELDS)
            records.append(dict(el, id=ident, parent=parent))
            children = el.get("children", [])
            require(isinstance(children, list))
            todo.extend((child, ident) for child in reversed(children))
        require(seen == elements.keys())

    ids, parents, nodes, state, computed = {"root"}, {"root"}, [], {}, {}
    for n in records:
        ident, kind, p = n["id"], n["type"], n["props"]
        require(
            re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]*", ident)
            and ident not in ids
            and n["parent"] in parents
        )
        ids.add(ident)
        if kind in META:
            require(not nodes and n["parent"] == "root")
            if kind == "state":
                require(isinstance(p["values"], dict))
                state.update(p["values"])
            elif kind == "computed":
                require(isinstance(p["items"], list))
                for item in p["items"]:
                    require(
                        isinstance(item["expr"], str) and item["name"] not in computed
                    )
                    computed[item["name"]] = item["expr"]
            else:
                require(p["version"] == 2)
        else:
            visual(n)
            for a in p.get("on", {}).values():
                require(a["op"] == "send" or a["target"] in state)
            nodes.append(n)
            parents.add(ident)
    require(sum(n["parent"] == "root" for n in nodes) == 1)
    require(not (state.keys() & computed.keys()))
    if protocol == SPEC:
        ident = "protocol"
        while ident in ids:
            ident += "_"
        records.insert(0, node(ident, "protocol", version=2))
    return records


def score(raw, protocol, task):
    try:
        nodes = decode(raw, protocol)
        process = subprocess.run(
            ["node", str(ROOT / "tests/eval_runtime_grader.mjs")],
            input=dump(dict(task=task, nodes=nodes)),
            encoding="utf-8",
            capture_output=True,
            check=True,
            timeout=15,
        )
        result = json.loads(process.stdout)
        return dict(valid=True, complete=all(result.values()), checks=result)
    except (
        ValueError,
        TypeError,
        AttributeError,
        IndexError,
        KeyError,
        RecursionError,
    ):
        return dict(valid=False, complete=False, checks={})


def prompt(protocol, shots, task):
    rules = (
        "Return raw JSON only, no fences. Use a single visual root. Allowed visual types and required string props: "
        + dump(FIELDS)
        + ". Render expressions use {{expr}}. Optional when is a top-level expression. "
        "on inside props maps click/change/submit to one action: set(target,value), toggle(target), "
        "update(target,byId,patch), send(message), each encoded as {op,...fields}. Event input is {{$value}}. "
        "Form submit buttons have submit:true. Derived fields are ordered {name,expr} items. "
        "Use the keys, text and casing specified in the task."
    )
    if protocol == FORM:
        rules += (
            " Emit one complete node per line, with id,type,parent,props. Start with protocol props.version=2. "
            "Root parent is root. Put state props.values and computed props.items at root before visuals. Parents first."
        )
    else:
        rules += (
            " Emit one object with root (element ID), elements (ID to {type,props,children:[IDs],when?}), "
            "optional state (initial values object) and computed (derived items array)."
        )
    turns = []
    if shots == "few-shot":
        for instruction, components in [
            ("Show a Hello greeting.", [node("hello", "text", text="Hello")]),
            (
                "Create a toggle editing quiet.",
                [
                    node("vars", "state", values={"quiet": False}),
                    node(
                        "quietMode",
                        "toggle",
                        label="Quiet",
                        value="{{quiet}}",
                        on=edit("quiet"),
                    ),
                ],
            ),
        ]:
            turns.extend(
                [
                    {"role": "user", "content": instruction},
                    {
                        "role": "assistant",
                        "content": encode(
                            [node("p", "protocol", version=2)] + components, protocol
                        ),
                    },
                ]
            )
    if task == "revise":
        turns.extend(
            [
                {"role": "user", "content": TASKS["card"]},
                {"role": "assistant", "content": encode(sample("card"), protocol)},
            ]
        )
    turns.append({"role": "user", "content": TASKS[task] + " Return the complete UI."})
    return rules, turns


def first_spec_visual(raw):
    """Walk completed top-level fields and elements without closing the document."""
    decoder = json.JSONDecoder()

    def space(i):
        while i < len(raw) and raw[i].isspace():
            i += 1
        return i

    i = space(0)
    require(raw[i] == "{")
    i = space(i + 1)
    while True:
        key, i = decoder.raw_decode(raw, i)
        i = space(i)
        require(raw[i] == ":")
        i = space(i + 1)
        if key == "elements":
            require(raw[i] == "{")
            i = space(i + 1)
            ident, i = decoder.raw_decode(raw, i)
            require(isinstance(ident, str) and ident)
            i = space(i)
            require(raw[i] == ":")
            element, i = decoder.raw_decode(raw, space(i + 1))
            visual(element)
            return True
        _, i = decoder.raw_decode(raw, i)
        i = space(i)
        require(raw[i] == ",")
        i = space(i + 1)


def first_visual(raw, protocol):
    try:
        if protocol == SPEC:
            return first_spec_visual(raw)
        for line in raw.splitlines():
            n = json.loads(line)
            if n.get("type") in FIELDS:
                require(isinstance(n["id"], str) and isinstance(n["parent"], str))
                visual(n)
                return True
    except (
        TypeError,
        AttributeError,
        KeyError,
        IndexError,
        ValueError,
        RecursionError,
    ):
        pass
    return False


def live(api, protocol, task, shots, responses):
    rules, turns = prompt(protocol, shots, task)
    rules += ' For additional catalog help you may return only {"type":"lookup"} once.'
    start = time.monotonic()
    metrics = dict(input_tokens=0, output_tokens=0, first_node_ms=None, lookups=0)
    for attempt in range(2):
        body = dict(
            model=api.model,
            instructions=rules,
            input=turns,
            stream=True,
            store=False,
            max_output_tokens=9000,
            reasoning={"effort": "low"},
        )
        request = Request(
            api.endpoint,
            data=dump(body).encode(),
            headers={
                "Authorization": "Bearer " + api.key,
                "Content-Type": "application/json",
                "Accept": "text/event-stream",
            },
        )
        raw = ""
        completed = False
        responses.append("")
        with urlopen(request, timeout=120) as stream:
            for line in stream:
                if not line.startswith(b"data:") or line[5:].strip() == b"[DONE]":
                    continue
                packet = json.loads(line[5:])
                kind = packet.get("type")
                if kind == "response.output_text.delta":
                    raw += packet["delta"]
                    responses[-1] = raw
                    if len(raw) > 180000:
                        raise ValueError("output limit")
                    if metrics["first_node_ms"] is None and first_visual(raw, protocol):
                        metrics["first_node_ms"] = round(
                            1000 * (time.monotonic() - start)
                        )
                elif kind == "response.completed":
                    completed = True
                    usage = packet["response"].get("usage") or {}
                    for key in ("input_tokens", "output_tokens"):
                        if metrics[key] is None or usage.get(key) is None:
                            metrics[key] = None
                        else:
                            metrics[key] += usage[key]
                    break
                elif kind in ("error", "response.failed", "response.incomplete"):
                    raise RuntimeError("provider did not complete generation")
        if not completed:
            raise RuntimeError("interrupted stream")
        try:
            lookup = json.loads(raw) == {"type": "lookup"}
        except ValueError:
            lookup = False
        if not lookup:
            break
        metrics["lookups"] += 1
        if not attempt:
            turns.extend(
                [
                    {"role": "assistant", "content": raw},
                    {
                        "role": "developer",
                        "content": "Catalog: " + rules + " Now return the complete UI.",
                    },
                ]
            )
    return dict(score(raw, protocol, task), **metrics)


def dry(protocol, task):
    good = encode(sample(task), protocol)
    # Remove an actual requested behavior while preserving the profile schema.
    partial = (
        encode(sample("card"), protocol)
        if task != "card"
        else good.replace("Sunny", "Rain")
    )
    specimens = [
        ("standard", good, True, True),
        ("missing-behavior", partial, True, False),
        ("truncated", good[:-1], False, False),
        (
            "unknown-type",
            good.replace('"type":"text"', '"type":"bogus"')
            if '"type":"text"' in good
            else good.replace('"type":"input"', '"type":"bogus"'),
            False,
            False,
        ),
    ]
    if task == "form":
        for label, action, complete in [
            ("broken-toggle", {"op": "set", "target": "extra", "value": False}, False),
            ("toggle-op", {"op": "toggle", "target": "extra"}, True),
        ]:
            nodes = sample(task)
            next(n for n in nodes if n["type"] == "toggle")["props"]["on"]["change"] = (
                action
            )
            specimens.append((label, encode(nodes, protocol), True, complete))
    for label, raw, valid, complete in specimens:
        row = score(raw, protocol, task)
        if (row["valid"], row["complete"]) != (valid, complete):
            raise AssertionError((protocol, task, label, row))
        if label == "standard" and not first_visual(raw, protocol):
            raise AssertionError("latency probe missed standard visual")
        yield dict(
            row,
            specimen=label,
            raw=raw,
            input_tokens=None,
            output_tokens=None,
            first_node_ms=None,
            lookups=0,
        )


def report(rows):
    groups = []
    for protocol in (FORM, SPEC):
        for shots in ("zero-shot", "few-shot"):
            subset = [
                r for r in rows if r["protocol"] == protocol and r["condition"] == shots
            ]
            group = dict(protocol=protocol, condition=shots, n=len(subset))
            for key in (
                "valid",
                "complete",
                "input_tokens",
                "output_tokens",
                "first_node_ms",
                "lookups",
            ):
                values = [r[key] for r in subset if r[key] is not None]
                group[key] = round(mean(values), 3) if values else None
            groups.append(group)
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--mode", choices=["dry-run", "live", "rescore"], default="dry-run"
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        help="write bakeoff.json and bakeoff.md (default: stdout)",
    )
    parser.add_argument("--input-dir", type=Path)
    args = parser.parse_args()
    if args.mode == "rescore" and not args.input_dir:
        parser.error("rescore requires --input-dir")
    api = load_config(ROOT / ".env") if args.mode == "live" else None
    if api and not api.key:
        parser.exit(
            2,
            f"Set {api.key_variable} in the environment or repository .env, "
            "and set FORMA_PROVIDER=openai or deepseek.\n",
        )
    rows = []

    def archive(slug, raw):
        rel = f"raw/{slug}.txt"
        path = args.output_dir / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(
            (raw.replace(api.key, "[redacted]") if api else raw).encode("utf-8")
        )
        return rel

    model = api.model if api else None
    if args.mode == "rescore":
        prior = json.loads(
            (args.input_dir / "bakeoff.json").read_text(encoding="utf-8")
        )
        model = prior.get("model")
        for row in prior["trials"]:
            path = (args.input_dir / row["raw_file"]).resolve()
            require(path.is_relative_to((args.input_dir / "raw").resolve()))
            raw = path.read_bytes().decode("utf-8")
            row.update(score(raw, row["protocol"], row["task"]))
            if "error" in row:
                row.update(valid=False, complete=False)
            if args.output_dir:
                row["raw_file"] = archive(path.stem, raw)
            rows.append(row)
    else:
        for task in TASKS:
            for protocol in (FORM, SPEC):
                for shots in ("zero-shot", "few-shot"):
                    responses = []
                    if api:
                        try:
                            results = [live(api, protocol, task, shots, responses)]
                        except (OSError, ValueError, RuntimeError, KeyError) as exc:
                            # Provider error bodies and endpoint URLs can contain credentials.
                            results = [
                                dict(
                                    valid=False,
                                    complete=False,
                                    checks={},
                                    error=type(exc).__name__,
                                    input_tokens=None,
                                    output_tokens=None,
                                    first_node_ms=None,
                                    lookups=None,
                                )
                            ]
                    else:
                        prompt(protocol, shots, task)
                        results = dry(protocol, task)
                    for result in results:
                        raw = result.pop("raw", responses[-1] if responses else "")
                        if args.output_dir:
                            slug = "-".join(
                                [
                                    task,
                                    "forma" if protocol == FORM else "spec",
                                    shots,
                                    result.get("specimen", "live"),
                                ]
                            )
                            for i, response in enumerate(responses[:-1]):
                                archive(slug + f"-attempt-{i + 1}", response)
                            result["raw_file"] = archive(slug, raw)
                        rows.append(
                            dict(
                                protocol=protocol, condition=shots, task=task, **result
                            )
                        )
    groups = report(rows)
    md = [
        f"# DSL bake-off ({args.mode})",
        "",
        "Offline rows are scorer controls. Tokens and latency are measured only for streaming model calls.",
        "Rates include failed trials. Means exclude unavailable measurements.",
        "",
        "| Protocol | Condition | Trials | Structure valid | Interaction complete | Mean input tokens | Mean output tokens | Mean first visual ms | Mean lookups |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for group in groups:
        md.append(
            "| "
            + " | ".join("—" if v is None else str(v) for v in group.values())
            + " |"
        )
    markdown = "\n".join(md) + "\n"
    data = json.dumps(
        dict(
            mode=args.mode,
            model=model,
            summary=groups,
            trials=rows,
        ),
        ensure_ascii=False,
        indent=2,
    )
    if args.output_dir:
        args.output_dir.mkdir(parents=True, exist_ok=True)
        (args.output_dir / "bakeoff.json").write_text(data + "\n", encoding="utf-8")
        (args.output_dir / "bakeoff.md").write_text(markdown, encoding="utf-8")
    else:
        print(data)
    print(markdown)
    return int(any("error" in row for row in rows))


if __name__ == "__main__":
    sys.exit(main())
