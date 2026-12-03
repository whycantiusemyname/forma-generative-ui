def series_row(props):
    values = props.get("values")
    if not isinstance(values, list):
        return ""
    text = "、".join(
        str(value) if type(value) in (int, float, str) else "—"
        for value in values[:96]
    )
    return f"- {props.get('label') or '数据系列'}　{text}"


def description(nodes):
    """Build a readable, model-independent alternative to the interactive view."""
    lines = []
    hidden = set()
    for node in nodes:
        kind, p = node["type"], node["props"]
        if kind in ("state", "protocol", "computed", "lifecycle") or node.get("parent") in hidden or "when" in node or "when" in p:
            hidden.add(node["id"])
            continue
        if kind == "each":
            lines.append("- 动态列表根据当前数据逐项显示。")
            hidden.add(node["id"])
            continue
        title = p.get("label") or p.get("title") or ""
        if kind in (
            "card",
            "section",
            "heading",
            "title",
            "flight-stage",
            "flight-search-controls",
        ):
            value = p.get("title") or p.get("text")
            if value:
                lines.append("### " + str(value))
        elif kind in (
            "text",
            "markdown",
            "callout",
            "quote",
            "caption",
            "text-only-markdown",
            "page-snapshot-prose",
            "bold",
            "italic",
            "blockquote",
            "excerpt",
            "reveal",
        ):
            value = p.get("text")
            if isinstance(value, str) and "{{" not in value:
                lines.append(value)
        elif kind == "countdown":
            lines.append(f"- {title or '倒计时'}，{p.get('seconds', 60)} 秒，可开始、暂停和重置。")
        elif kind == "sandbox-app":
            label = str(p.get("title") or "交互沙箱应用")
            summary = str(p.get("summary") or "").strip()
            lines.append(f"### {label}（离线沙箱应用）")
            if summary:
                lines.append(summary)
        elif kind == "list" and p.get("editable") and isinstance(p.get("items"), list):
            lines.append("- " + str(title or "可勾选和筛选的清单"))
            for item in p["items"][:12]:
                text = item.get("text") if isinstance(item, dict) else item
                if isinstance(text, str):
                    lines.append("- " + text)
        elif kind == "slider":
            lines.append(
                f"- {title or '滑块'}　{p.get('min', 0)}–{p.get('max', 100)} {p.get('unit', '')}".rstrip()
            )
        elif kind in ("button", "form") and p.get("action") == "send":
            message = p.get("message")
            if isinstance(message, str) and "{{" not in message and message.strip():
                lines.append(f"- {title or '发送'}将发送“{message}”")
            else:
                lines.append(f"- {title or '提交'}会把填写的内容发到当前对话。")
        elif kind in (
            "radio",
            "radio-group",
            "select",
            "segments",
            "segmented-control",
            "native-menu",
            "quiz",
        ):
            choices = (
                [
                    str(v.get("label", "") if isinstance(v, dict) else v)
                    for v in p.get("options", [])
                    if isinstance(v, (str, int, float, dict))
                ]
                if isinstance(p.get("options"), list)
                else []
            )
            if choices:
                lines.append(
                    "- "
                    + str(p.get("question") or title or "选项")
                    + "　"
                    + " / ".join(choices[:12])
                )
        elif kind == "chart-series":
            lines.append(series_row(p))
        elif kind in ("plot", "chart"):
            series = p.get("series")
            if kind == "chart" and p.get("layout") == "explorer":
                lines.append("### " + str(title or "数据图表"))
                if isinstance(p.get("labels"), list):
                    lines.append("横轴　" + "、".join(str(v) for v in p["labels"][:96]))
                if isinstance(series, list):
                    lines.extend(series_row(s) for s in series[:8] if isinstance(s, dict))
            elif isinstance(series, list):
                labels = [
                    str(s.get("label", "曲线")) for s in series if isinstance(s, dict)
                ]
                if labels:
                    lines.append("- " + str(title or "图像") + "　" + "、".join(labels))
        elif kind == "math" and isinstance(p.get("latex"), str):
            lines.append("$$\n" + p["latex"] + "\n$$")
        elif kind == "flashcard":
            lines.extend([str(p.get("front", "")), str(p.get("back", ""))])
        elif kind == "image":
            lines.append(str(p.get("alt") or p.get("caption") or "图片"))
        elif (
            kind
            in (
                "vector",
                "swatch",
                "number",
                "input",
                "progress",
                "stat",
                "heatmap",
                "bars",
                "donut",
            )
            and title
        ):
            lines.append("- " + str(title))
        elif kind == "flight-row-header":
            data = [
                str(p[k])
                for k in ("airline", "from", "depart", "to", "arrive", "price")
                if p.get(k)
            ]
            if data:
                lines.append("- " + " · ".join(data))
        elif (
            title
            and isinstance(title, str)
            and kind not in ("tab", "slide", "grid-item", "flow-item")
        ):
            lines.append("- " + title)
        if len(lines) >= 26:
            break
    return "\n\n".join(s for s in lines if s and "{{" not in s)[:4500]
