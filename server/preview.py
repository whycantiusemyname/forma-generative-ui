"""Read-only previews of display text and complete table rows in an unfinished record."""
import json
import re

TEXT_TYPES = {"intro", "text", "heading", "title", "caption", "markdown", "text-only-markdown", "table-cell"}
TEXT_FIELD = re.compile(r'"text"\s*:\s*"((?:[^"\\\r\n]|\\.)*)\\?\Z')
ROWS_FIELD = re.compile(r'"rows"\s*:\s*\[')
DECODER = json.JSONDecoder()


def preview_record(buffer):
    if not buffer.startswith("{") or len(buffer) > 24000:
        return None

    if re.search(r'"(?:when|on)"|"type"\s*:\s*"(?:state|protocol|computed|each|group)"', buffer):
        return None

    # Reconstruct only an open display string. Let JSON validate the field path,
    # escapes and keys. A delta may end halfway through a Unicode escape.
    match = TEXT_FIELD.search(buffer)
    if match:
        prefix = buffer[:match.end(1)]
        incomplete_escape = re.search(r'(?<!\\)((?:\\\\)*)\\u[\da-fA-F]{0,3}$', prefix)
        if incomplete_escape:
            prefix = prefix[:incomplete_escape.start()] + incomplete_escape[1]
        for closing in ('"}', '"}}'):
            try:
                item = json.loads(prefix + closing)
            except ValueError:
                continue
            kind = item.get("type")
            if not isinstance(kind, str) or kind not in TEXT_TYPES:
                return None
            props = item if kind == "intro" else item.get("props")
            value = props.get("text") if isinstance(props, dict) else None
            if isinstance(value, str) and value:
                # A split surrogate pair cannot be sent as UTF-8. An unfinished
                # binding must not be evaluated by the Worker.
                if re.search(r'[\ud800-\udfff]', value) or "{{" in value:
                    return None
                return item
        # For a flat table the last string may still belong to an unfinished row.

    match = ROWS_FIELD.search(buffer)
    if match:
        try:
            item = json.loads(buffer[:match.end()] + "]}}")
        except ValueError:
            return None
        props = item.get("props")
        if item.get("type") != "table" or not isinstance(props, dict) or props.get("rows") != []:
            return None
        rest = buffer[match.end():].lstrip()
        while rest.startswith("["):
            try:
                row, end = DECODER.raw_decode(rest)
            except ValueError:
                break
            props["rows"].append(row)
            rest = rest[end:].lstrip()
            if not rest.startswith(","):
                break
            rest = rest[1:].lstrip()
        return item
    return None
