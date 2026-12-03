"""GenUI Authoring Guide, behavioral-assertion recipes, and intent-weighted router."""

import json
import re
from functools import lru_cache
from pathlib import Path

RECIPES_DIR = Path(__file__).parent / "recipes"
RECIPE_ORDER = (
    "monitor-crud",
    "physics-svg",
    "study-cards",
    "budget-planner",
    "tool-workbench",
    "canvas-simulator",
)

MIN_MATCH_SCORE = 5.0

_ASCII_WORD_RE = re.compile(r"^[a-z0-9][a-z0-9 _-]*$")

_BUILD_ACTION_RE = re.compile(
    r"做一|做个|帮我做|给我做|生成一个|生成个|搭建|创建|设计一个|构建|开发一个|"
    r"画一个|画个|来一个|写一个|交互式|支持.{0,12}(?:翻转|筛选|增删|调节|计算|换算|记录|提醒|暂停|重置)|"
    r"\b(?:build|create|make\s+(?:a|an|me)|design\s+(?:a|an)|generate\s+(?:a|an)|interactive)\b",
    re.I,
)

_UI_INTENT_RE = re.compile(
    r"做一|做个|帮我做|生成|搭建|创建|设计|构建|开发|交互|界面|面板|工作台|控制台|"
    r"监控台|实验台|实验室|模拟器|仿真|沙盘|沙箱|规划器|计算器|换算器|复习卡|记忆卡|"
    r"闪卡|抽认卡|清单|表单|增删|画板|小游戏|试射|"
    r"\b(?:build|create|make|design|generate|interactive|app|ui|widget|dashboard|"
    r"workbench|simulator|simulation|planner|tracker|calculator|converter|flashcards?|"
    r"crud|canvas|sandbox|mini[- ]?game|lab)\b",
    re.I,
)

_PLAIN_QA_RE = re.compile(
    r"^(?:请?\s*)?(?:解释|说明|介绍|什么是|为什么|如何理解|总结|概括|翻译|润色|"
    r"写一首|讲个|你好|嗨|请问.{0,6}(?:是什么|为什么|怎么理解)|"
    r"hi\b|hello\b|hey\b|what is\b|what are\b|explain\b|summarize\b|summary of\b|"
    r"define\b|how does\b|why does\b|write a poem\b|tell me a joke\b|translate\b)",
    re.I,
)

_SANDBOX_CUE_RE = re.compile(
    r"\bcanvas\b|画布|弹性碰撞|碰撞|粒子|画板|自由绘制|涂鸦|小游戏|迷你游戏|弹球|"
    r"webgl|物理引擎|游戏循环|沙箱|sandbox-app|"
    r"\b(?:collision|particle|particles|freehand|mini[- ]?game|drawing board|2d physics)\b",
    re.I,
)

_PHYSICS_SVG_CUE_RE = re.compile(
    r"斜抛|抛体|平抛|射程|弹道|初速度|仰角|发射角|重力加速度|试射|"
    r"\b(?:projectile|trajectory|ballistic|launch angle|parabola)\b",
    re.I,
)


def _encode_compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def _keyword_matches(text, keyword):
    kw = keyword.strip().lower()
    if not kw:
        return False
    if _ASCII_WORD_RE.fullmatch(kw):
        return re.search(rf"(?<![a-z0-9_]){re.escape(kw)}(?![a-z0-9_])", text) is not None
    return kw in text


@lru_cache(maxsize=1)
def load_guide():
    path = RECIPES_DIR / "guide.json"
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_recipes():
    recipes = {}
    for recipe_id in RECIPE_ORDER:
        path = RECIPES_DIR / f"{recipe_id}.json"
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            recipes[data["id"]] = data
    for path in sorted(RECIPES_DIR.glob("*.json")):
        if path.name == "guide.json":
            continue
        stem = path.stem
        if stem not in recipes:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("id"), str):
                recipes[data["id"]] = data
    return recipes


def list_recipe_ids():
    return tuple(load_recipes().keys())


def get_recipe(recipe_id):
    if not isinstance(recipe_id, str):
        return None
    return load_recipes().get(recipe_id.strip())


def score_recipe(prompt, recipe):
    if not isinstance(prompt, str) or not prompt.strip():
        return 0.0, 0
    text = prompt.strip().lower()
    strong_hits = sum(
        1 for kw in recipe.get("keywords", ()) if _keyword_matches(text, kw)
    )
    weak_hits = sum(
        1 for kw in recipe.get("secondaryKeywords", ()) if _keyword_matches(text, kw)
    )
    total_hits = strong_hits + weak_hits
    if total_hits == 0:
        return 0.0, 0

    score = strong_hits * 4.0 + weak_hits * 1.5

    has_build_action = _BUILD_ACTION_RE.search(text) is not None
    has_ui_intent = _UI_INTENT_RE.search(text) is not None
    is_plain_qa = _PLAIN_QA_RE.search(text) is not None

    if is_plain_qa and not has_build_action:
        score -= 5.0
    elif has_ui_intent:
        score += 2.5

    rid = recipe.get("id", "")
    track = recipe.get("track", "dsl-v2")
    has_sandbox_cue = _SANDBOX_CUE_RE.search(text) is not None
    has_physics_cue = _PHYSICS_SVG_CUE_RE.search(text) is not None

    if track == "sandbox-app" and has_sandbox_cue:
        score += 3.0
    elif rid == "physics-svg":
        if has_physics_cue:
            score += 4.0
        elif has_sandbox_cue:
            score -= 3.0

    return score, strong_hits


def match_recipe(prompt):
    if not isinstance(prompt, str) or not prompt.strip():
        return None, 0.0
    text = prompt.strip().lower()
    has_build_action = _BUILD_ACTION_RE.search(text) is not None
    has_ui_intent = _UI_INTENT_RE.search(text) is not None
    is_plain_qa = _PLAIN_QA_RE.search(text) is not None

    # Casual Q&A with no explicit UI-building request should receive 0 chars.
    if is_plain_qa and not has_build_action:
        return None, 0.0

    best_recipe = None
    best_score = 0.0
    best_strong = 0
    for recipe in load_recipes().values():
        score, strong_hits = score_recipe(prompt, recipe)
        if score > best_score or (score == best_score and strong_hits > best_strong):
            best_recipe = recipe
            best_score = score
            best_strong = strong_hits

    if best_recipe is None or best_score < MIN_MATCH_SCORE:
        return None, best_score
    if best_strong == 0 and not has_ui_intent:
        return None, best_score
    return best_recipe, best_score


def _fit_lines(lines, max_chars):
    if max_chars <= 0:
        return ""
    out = []
    used = 0
    for line in lines:
        add = len(line) + (1 if out else 0)
        if used + add <= max_chars:
            out.append(line)
            used += add
        else:
            if not out:
                return line[:max_chars]
            break
    return "\n".join(out)


def _format_sandbox_guidance():
    guide = load_guide()
    sb = guide["dualTrack"]["sandboxApp"]
    lines = [
        "[Sandbox Track · sandbox-app]",
        "When: " + "; ".join(sb["when"]),
        *[f"- {rule}" for rule in sb["rules"]],
        "Lookup recipe:canvas-simulator for a complete offline 2D Canvas elastic collision example.",
    ]
    return "\n".join(lines)


def _format_authoring_guide():
    guide = load_guide()
    dt = guide["dualTrack"]
    theme = guide["darkThemeAndHierarchy"]
    lines = [
        f"[Guide · {guide['title']} (v{guide['version']})]",
        f"Track 1 — {dt['dslV2']['label']}: " + "; ".join(dt["dslV2"]["when"]),
        *[f"  - {r}" for r in dt["dslV2"]["rules"]],
        f"Track 2 — {dt['sandboxApp']['label']}: " + "; ".join(dt["sandboxApp"]["when"]),
        *[f"  - {r}" for r in dt["sandboxApp"]["rules"]],
        "Control selection matrix:",
        *[f"  - {c['control']}: {c['useWhen']} ({c['tips']})" for c in guide["controlMatrix"]],
        f"Dark theme & hierarchy: {theme['surface']}",
        *[f"  - SVG: {s}" for s in theme["svg"]],
        *[f"  - Buttons: {b}" for b in theme["buttons"]],
        "  - Tones: " + ", ".join(f"{k}={v}" for k, v in theme["tones"].items()),
        "High-frequency anti-patterns:",
        *[f"  - [{a['id']}] {a['rule']}" for a in guide["antiPatterns"]],
    ]
    return "\n".join(lines)


def _format_recipe(recipe, max_chars=None, compact=False):
    guide = load_guide()
    track = recipe["track"]
    lines = [
        f"[Authoring Guidance · recipe:{recipe['id']} · track:{track}]",
        f"{recipe['title']}: {recipe['summary']}",
    ]
    for tip in recipe.get("tips", ()):
        lines.append(f"- {tip}")

    # Add concise track-relevant anti-patterns from guide.json
    anti = guide.get("antiPatterns", ())
    if track == "sandbox-app":
        picked = [
            a for a in anti if a["id"] in ("no_external_cdn_in_sandbox", "sandbox_capabilities_v1")
        ]
    else:
        picked = [
            a
            for a in anti
            if a["id"] in ("no_computed_shadow", "no_index_key_in_writable_each", "no_uid_in_render")
        ]
    for item in picked:
        lines.append(f"- Rule ({item['id']}): {item['rule']}")

    nodes = recipe.get("nodes", ())
    if nodes:
        if compact and track == "sandbox-app":
            # Keep sandbox guidance compact when max_chars is tight by summarizing props keys if full node doesn't fit
            node_lines = [_encode_compact(n) for n in nodes]
            candidate = lines + ["Reference NDJSON:"] + node_lines
            joined = "\n".join(candidate)
            if max_chars is None or len(joined) <= max_chars:
                return joined
            # Fall back to structural skeleton so model still sees exact schema + bind + capabilities
            skel = []
            for n in nodes:
                if n.get("type") == "sandbox-app":
                    p = n.get("props", {})
                    skel.append(
                        _encode_compact(
                            {
                                "id": n["id"],
                                "parent": n["parent"],
                                "type": "sandbox-app",
                                "props": {
                                    "title": p.get("title", ""),
                                    "height": p.get("height", 420),
                                    "bind": p.get("bind", "simState"),
                                    "capabilities": p.get("capabilities", ["state", "resize"]),
                                    "initialState": p.get("initialState", {}),
                                    "html": "<div id='app'>...</div>",
                                    "css": "...",
                                    "js": "(function(){ /* offline canvas loop */ })();",
                                },
                            }
                        )
                    )
                else:
                    skel.append(_encode_compact(n))
            lines.append("Reference NDJSON skeleton:")
            lines.extend(skel)
        else:
            lines.append("Reference NDJSON:")
            for n in nodes:
                lines.append(_encode_compact(n))

    if max_chars is None:
        return "\n".join(lines)
    return _fit_lines(lines, max_chars)


def _format_recipe_index():
    lines = ["[Available Guides & Recipes]"]
    lines.append("- guide:authoring — Dual-track criteria, control matrix, dark theme & anti-patterns")
    lines.append("- sandbox — sandbox-app rules, capabilities [\"state\",\"resize\"], offline contract")
    for rid, recipe in load_recipes().items():
        lines.append(f"- recipe:{rid} [{recipe['track']}] — {recipe['title']}: {recipe['summary']}")
    return "\n".join(lines)


def lookup_guidance(name):
    if not isinstance(name, str):
        return ""
    key = name.strip().lower()
    if not key:
        return ""
    if key == "sandbox":
        return _format_sandbox_guidance()
    if key == "guide:authoring":
        return _format_authoring_guide()
    if key == "recipes":
        return _format_recipe_index()
    if key.startswith("recipe:"):
        rid = key[len("recipe:") :].strip()
        recipe = get_recipe(rid)
        if recipe is not None:
            return _format_recipe(recipe, max_chars=None, compact=False)
    return ""


def select_guidance(prompt, max_chars=2800):
    if not isinstance(prompt, str) or not prompt.strip() or max_chars <= 0:
        return ""
    recipe, _score = match_recipe(prompt)
    if recipe is None:
        return ""
    return _format_recipe(recipe, max_chars=max_chars, compact=True)
