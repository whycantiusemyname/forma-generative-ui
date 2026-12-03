import json
import re
from pathlib import Path

from .recipes import lookup_guidance, select_guidance

HERE = Path(__file__).parent
BASE = json.loads((HERE / "components.json").read_text(encoding="utf-8"))
REFERENCE = json.loads((HERE / "reference.json").read_text(encoding="utf-8"))
GROUPS = {
    "layout": "card section grid row stack tabs tab details carousel slide divider spacer".split(),
    "type": "heading text markdown caption badge callout quote list steps table stat progress code math timeline icon link".split(),
    "controls": "slider number input select segments radio toggle button checkbox textarea date color stepper rating popover".split(),
    "charts": "plot chart-series bars donut vector swatch matrix scatter heatmap diagram segmented-bar".split(),
    "learning": [
        "quiz",
        "flashcard",
        "tabs",
        "tab",
        "steps",
        "math",
        "flashcard-flip",
        "learning-course-icon",
        "learning-course-reminder-time-picker",
    ],
    "motion": ["countdown"],
    "media": ["image", "link"],
    "travel": [],
}
COMPONENTS = dict(BASE)
for family, entries in REFERENCE.items():
    COMPONENTS.update(entries)
    GROUPS[family].extend(entries)
FOCUSED = json.loads((HERE / "schema.json").read_text(encoding="utf-8"))
SCHEMA = {name: {"legacy": True} for name in COMPONENTS}
SCHEMA.update(FOCUSED)
GROUPS["dynamic"] = ["protocol", "state", "computed", "lifecycle", "group", "each"]
GROUPS["sandbox"] = ["sandbox-app"]
DYNAMIC = """Declare root protocol, state and computed before visual nodes. Example (NDJSON):
{"id":"p","parent":"root","type":"protocol","props":{"version":2}}
{"id":"s","parent":"root","type":"state","props":{"values":{"edit":false,"rows":[{"id":"a","name":"A"}]}}}
{"id":"c","parent":"root","type":"computed","props":{"items":[{"name":"visible","expr":"{{filter(rows,r => r.id != '')}}"}]}}
{"id":"switch","type":"toggle","props":{"bind":"edit","label":"Edit"}}
{"id":"loop","type":"each","when":"{{edit}}","props":{"in":"{{visible}}","as":"r","key":"{{r.id}}","source":"rows"}}
{"id":"name","parent":"loop","type":"input","props":{"value":"{{r.name}}","on":{"change":{"op":"update","target":"rows","byId":"{{r.id}}","patch":{"name":"{{$value}}"}}}}}
{"id":"del","parent":"loop","type":"button","props":{"label":"Delete","on":{"click":{"op":"remove","target":"rows","byId":"{{r.id}}"}}}}
One root lifecycle before visual nodes may declare onMount, watches and timers. Automatic actions forbid send, openUrl and copy, including inside if branches.
group is transparent; each supports index. Event actions run in order. Use len/filter/count/find/some/every/includes/map/sum/sortBy/slice/join. For update/remove select byId or a where predicate. uid() is event-only.
Actions: set(target,value), toggle(target), reset(targets?), push(target,item), if(test,then,else?), copy(text), openUrl(url), send(message), toast(text), openEntityDetail(refId), callTool(tool,args?,resultTarget?,statusTarget?,errorTarget?). Call clock_convert, unit_convert or dataset_query directly. Declare writable state keys for tool outputs."""


def signature(name, schema):
    fields = []
    for key, spec in schema["props"].items():
        value = "|".join(map(str, spec.get("enum", []))) or spec["type"]
        if "min" in spec:
            value += f"[{spec['min']}..{spec['max']}]"
        fields.append(key + ("" if spec["required"] else "?") + ":" + value)
    return ", ".join(fields) + " " + schema.get("description", "")


COMPONENTS.update({name: signature(name, schema) for name, schema in FOCUSED.items()})
PROTOCOL = (HERE / "protocol.txt").read_text(encoding="utf-8").strip()
ROUTES = [
    (
        r"动态列表|筛选|监控|增删|表单|联动|实验|记录|对比|沙盘|试射|模拟|仿真|调试|筹备|计算器|交互|复习卡|crud|dynamic list|filter|monitor|\bforms?\b|simulat|workbench|sandbox",
        "dynamic",
    ),
    (
        r"\bcanvas\b|画布|弹性碰撞|碰撞|粒子|小游戏|迷你游戏|涂鸦|自由绘制|手绘板|画板|webgl|物理引擎|游戏循环|弹球|沙箱|sandbox-app|\bmini[- ]?game\b|\bcollision\b|\bparticle\b|\bfreehand\b|\bdrawing board\b|\b2d physics\b",
        "sandbox",
    ),
    (r"\bsvg\b|矢量|插画|插图|示意图|画一|画个|画张|手绘|绘制|贺卡|生日礼物|illustration|vector drawing", "svg vector"),
    (r"测验|出.{0,3}题|选择题|quiz|trivia|flash.?card|记忆卡|抽认卡", "quiz flashcard"),
    (r"颜色|配色|混色|灰度|rgb|colou?r|色块", "swatch color slider stat"),
    (
        r"波形|示波|正弦|函数|oscillo|sine|waveform|function plot",
        "plot segments slider",
    ),
    (r"图表|折线|面积图|柱状|比较趋势|chart|graph|bar plot|趋势", "chart chart-series bars"),
    (r"热力图|heatmap|卷积", "heatmap matrix"),
    (r"饼图|环形图|预算|pie chart|donut", "pie-chart donut segmented-bar"),
    (r"流程图|diagram|flowchart|散点|scatter", "diagram scatter"),
    (
        r"航班|机场|机票|flight|airport|itinerary",
        "flight-search-controls flight-airport-picker flight-calendar-modal flight-passenger-popover flight-row-header flight-selection-region flight-results-filter-control flight-booking-continue",
    ),
    (
        r"动效|动画|animation|skeleton|骨架|loading|加载",
        "loading-block shimmer-text transition animate-group animate-item lottie",
    ),
    (r"滑动卡|卡片堆|swipe|轮播|carousel", "swipe-stack slide carousel"),
    (r"清单|待办|增删|checklist|to.do.list", "list"),
    (r"倒计时|计时器|countdown|timer", "countdown"),
    (r"日期|日历|date.picker|calendar", "date-picker"),
    (r"表格|table|对照表", "table table-section table-row table-cell"),
    (
        r"文档|markdown|摘要|citation|引用|video|视频|地图|map",
        "page-snapshot-prose citation-pill youtube legacy-map-thumbnail",
    ),
    (
        r"表单|填写|填好|提交|学习单|\bform\b",
        "form input number textarea select",
    ),
    (r"标签输入|tag input", "form chip-input"),
    (r"弹窗|dialog", "host-modal"),
    (r"下拉|dropdown", "select"),
]
CORE = {
    "card",
    "text",
    "grid",
    "row",
    "stack",
    "heading",
    "markdown",
    "slider",
    "button",
}


def initial_names(prompt, previous=()):
    chosen = list(
        dict.fromkeys(n for n in previous if n in COMPONENTS and n not in CORE)
    )[:10]
    for pattern, words in ROUTES:
        if re.search(pattern, prompt, re.I):
            chosen.extend(words.split())
    # An explicitly named component should always be documented even in an unusual request.
    chosen.extend(
        word
        for word in re.findall(r"[a-z][a-z0-9-]*", prompt.lower())
        if word in COMPONENTS and word not in CORE
    )
    return list(dict.fromkeys(chosen))[:28]


def expand(requested):
    if not isinstance(requested, list):
        return []
    found = []
    for item in requested[:10]:
        if isinstance(item, str):
            key = item.strip()
            if key in GROUPS:
                found.extend(GROUPS[key])
            elif key in COMPONENTS:
                found.append(key)
            elif lookup_guidance(key):
                found.append(key)
    return list(dict.fromkeys(found))[:75]


def lookup(names):
    """Resolve component families, component names, sandbox docs, guides, and recipes."""
    if isinstance(names, str):
        items = [names]
    elif isinstance(names, (list, tuple, set)):
        items = [x for x in names if isinstance(x, str)]
    else:
        return ""
    sections = []
    comp_names = []
    include_dynamic = False
    include_sandbox = False
    seen_guidance = set()
    for raw in items[:10]:
        key = raw.strip()
        if not key:
            continue
        if key == "sandbox":
            comp_names.extend(GROUPS["sandbox"])
            include_sandbox = True
            continue
        if key == "dynamic":
            comp_names.extend(GROUPS["dynamic"])
            include_dynamic = True
            continue
        if key in GROUPS:
            comp_names.extend(GROUPS[key])
            continue
        if key in COMPONENTS:
            comp_names.append(key)
            if key in GROUPS["dynamic"]:
                include_dynamic = True
            if key == "sandbox-app":
                include_sandbox = True
            continue
        guidance = lookup_guidance(key)
        if guidance and key not in seen_guidance:
            seen_guidance.add(key)
            sections.append(guidance)
    if comp_names:
        docs = "\n".join(
            f"{name}: {COMPONENTS[name]}"
            for name in dict.fromkeys(comp_names)
            if name in COMPONENTS
        )
        if docs:
            sections.insert(0, docs)
    if include_dynamic:
        sections.append(DYNAMIC)
    if include_sandbox:
        sb = lookup_guidance("sandbox")
        if sb:
            sections.append(sb)
    return "\n\n".join(sections)


def instructions(names, final=False, prompt=None):
    selected = sorted(CORE)
    guidance_blocks = []
    seen_guidance = set()
    has_sandbox = False
    for name in names:
        if name == "dynamic":
            selected.extend(GROUPS["dynamic"])
        elif name == "sandbox":
            selected.extend(GROUPS["sandbox"])
            has_sandbox = True
        elif name in COMPONENTS:
            selected.append(name)
            if name == "sandbox-app":
                has_sandbox = True
        else:
            text = lookup_guidance(name)
            if text and name not in seen_guidance:
                seen_guidance.add(name)
                guidance_blocks.append(text)
    docs = "\n".join(
        f"{name}: {COMPONENTS[name]}"
        for name in dict.fromkeys(selected)
        if name in COMPONENTS
    )
    if "dynamic" in names or any(n in GROUPS["dynamic"] for n in names):
        docs += "\n" + DYNAMIC
    if has_sandbox:
        sb = lookup_guidance("sandbox")
        if sb:
            docs += "\n" + sb
    extra = ""
    if guidance_blocks:
        extra += "\n\n" + "\n\n".join(guidance_blocks)
    if isinstance(prompt, str) and prompt.strip():
        routed = select_guidance(prompt)
        if routed and routed not in extra:
            extra += "\n\n" + routed
    end = "\nUse the supplied schemas now; emit the answer directly." if final else ""
    return PROTOCOL + ("\nSelected component schemas:\n" + docs if docs else "") + extra + end
