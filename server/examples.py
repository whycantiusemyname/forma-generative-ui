"""Curated conversations using exactly the same node format as model answers."""

from .stylebook import stylebook


def node(ident, component, parent="root", **props):
    return {"id": ident, "type": component, "parent": parent, "props": props}


def range_input(ident, parent, label, bind, lo, hi, step, default, unit="", digits=0):
    return node(
        ident,
        "slider",
        parent,
        label=label,
        bind=bind,
        min=lo,
        max=hi,
        step=step,
        default=default,
        unit=unit,
        digits=digits,
    )


def example(key, title, category, description, icon, color, prompt, intro, nodes):
    return dict(
        key=key,
        title=title,
        category=category,
        description=description,
        icon=icon,
        color=color,
        prompt=prompt,
        intro=intro,
        nodes=nodes,
    )


WAVE = example(
    "wave",
    "波形与振幅",
    "信号与声音",
    "调节频率和振幅，比较四种周期信号。",
    "wave",
    "violet",
    "做一个波形实验室，让我直观看到频率和振幅怎样改变波形。",
    "可以。拖动频率看波峰靠近或散开，调节振幅看波峰变高或变低。你也可以切换波形，比较同一组参数的效果。",
    [
        node(
            "card",
            "card",
            title="波形实验室",
            subtitle="周期信号发生器",
            icon="wave",
            tone="violet",
        ),
        node(
            "scope",
            "plot",
            "card",
            title="信号输出",
            xMin=0,
            xMax=1,
            yMin=-1.5,
            yMax=1.5,
            xUnit="s",
            yUnit="V",
            animate=True,
            theme="dark",
            series=[
                {
                    "label": "输出波形",
                    "expr": "amp * wave(shape, 2*pi*(freq*x - t*0.28))",
                    "color": "violet",
                }
            ],
        ),
        node(
            "shape",
            "segments",
            "card",
            label="波形",
            bind="shape",
            default="sine",
            options=[
                {"label": "正弦波", "value": "sine"},
                {"label": "方波", "value": "square"},
                {"label": "三角波", "value": "triangle"},
                {"label": "锯齿波", "value": "saw"},
            ],
        ),
        node("controls", "grid", "card", columns=2),
        range_input("freq", "controls", "频率", "freq", 0.5, 8, 0.1, 2, "Hz", 1),
        range_input("amp", "controls", "振幅", "amp", 0.1, 1.5, 0.05, 1, "V", 2),
    ],
)

GRAY = example(
    "gray",
    "灰度与半调",
    "图像与色彩",
    "同一个像素值如何变成明暗不同的点阵。",
    "palette",
    "teal",
    "连续的灰度，怎样用黑白两种颜色印出来？",
    "左边是连续灰度，右边用 4 × 4 的有序阈值矩阵近似同样的亮度。拖动滑块，看看白点怎样增加。",
    [
        node(
            "card",
            "card",
            title="半调印刷实验",
            subtitle="连续色调与有序抖动",
            icon="palette",
            tone="teal",
        ),
        node("panes", "grid", "card", columns=2),
        node(
            "color",
            "swatch",
            "panes",
            label="原始灰度",
            color="{{rgb(gray,gray,gray)}}",
            detail="{{hex(gray,gray,gray)}}",
        ),
        node(
            "dots",
            "matrix",
            "panes",
            size=4,
            label="半调像素",
            values=[
                "{{gray > " + str(round((i + 0.5) * 255 / 16)) + " ? 255 : 0}}"
                for i in [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
            ],
        ),
        range_input("gray", "card", "像素灰度", "gray", 0, 255, 1, 128),
        node(
            "note",
            "callout",
            "card",
            tone="teal",
            title="观察",
            text="抖动块只有 17 个亮度台阶，原始灰度有 256 级。",
        ),
    ],
)

BELL = example(
    "bell",
    "正态分布的形状",
    "概率与统计",
    "移动均值，比较标准差与曲线宽度。",
    "chart",
    "blue",
    "让我动手试试均值和标准差如何改变正态分布。",
    "均值决定曲线中心，标准差决定数据分散的程度。曲线下的总面积始终为 1。",
    [
        node(
            "card",
            "card",
            title="正态分布",
            subtitle="概率密度曲线",
            icon="chart",
            tone="blue",
        ),
        node(
            "density",
            "plot",
            "card",
            title="概率密度",
            xMin=-6,
            xMax=6,
            yMin=0,
            yMax=1,
            theme="light",
            series=[
                {
                    "label": "概率密度",
                    "expr": "exp(-pow(x-mu,2)/(2*pow(sd,2)))/(sd*sqrt(2*pi))",
                    "color": "blue",
                }
            ],
        ),
        node("inputs", "grid", "card", columns=2),
        range_input("mu", "inputs", "均值 μ", "mu", -3, 3, 0.1, 0, "", 1),
        range_input("sd", "inputs", "标准差 σ", "sd", 0.4, 2.5, 0.1, 1, "", 1),
        node("more", "details", "card", title="查看概率密度公式"),
        node(
            "formula",
            "math",
            "more",
            latex=r"f(x)=\frac{1}{\sigma\sqrt{2\pi}}\,e^{-\frac{(x-\mu)^2}{2\sigma^2}}",
        ),
    ],
)

BEZIER = example(
    "bezier",
    "贝塞尔曲线",
    "几何与运动",
    "移动控制点，观察一条二次曲线怎样弯折。",
    "orbit",
    "rose",
    "如何用一个控制点改变曲线的走向？",
    "两端的位置固定。中间的控制点像一根牵引线，改变它的坐标就能改变曲线的弯曲程度。",
    [
        node(
            "card",
            "card",
            title="贝塞尔曲线",
            subtitle="二次曲线与控制点",
            icon="orbit",
            tone="rose",
        ),
        node(
            "drawing",
            "vector",
            "card",
            width=500,
            height=210,
            label="二次贝塞尔曲线",
            background="#fcf4f5",
            elements=[
                {
                    "shape": "polyline",
                    "points": "30,175 {{cx}},{{cy}} 470,55",
                    "fill": "none",
                    "stroke": "#d8a4b1",
                    "strokeWidth": 2,
                    "strokeDasharray": "5 5",
                },
                {
                    "shape": "path",
                    "d": "M30 175 Q {{cx}} {{cy}} 470 55",
                    "fill": "none",
                    "stroke": "#b45278",
                    "strokeWidth": 5,
                },
                {"shape": "circle", "cx": 30, "cy": 175, "r": 6, "fill": "#41263e"},
                {"shape": "circle", "cx": 470, "cy": 55, "r": 6, "fill": "#41263e"},
                {
                    "shape": "circle",
                    "cx": "{{cx}}",
                    "cy": "{{cy}}",
                    "r": 8,
                    "fill": "#e884a3",
                    "stroke": "#934365",
                    "strokeWidth": 2,
                },
            ],
        ),
        node("coords", "grid", "card", columns=2),
        range_input("cx", "coords", "控制点 X", "cx", 20, 480, 1, 190),
        range_input("cy", "coords", "控制点 Y", "cy", 10, 200, 1, 30),
        node("formula", "math", "card", latex=r"B(t)=(1-t)^2 P_0+2(1-t)tP_1+t^2P_2"),
    ],
)

BUDGET = example(
    "budget",
    "预算分配",
    "数据与比较",
    "用环形图和分项表查看一份示例预算。",
    "chart",
    "amber",
    "用一个可调的图表解释预算分配。",
    "这是一份示例预算。调节学习投入，环形图、总额和占比会一起变化。",
    [
        node(
            "card",
            "card",
            title="每月预算",
            subtitle="示例数据 · 元",
            icon="chart",
            tone="amber",
        ),
        node("parts", "grid", "card", columns=2),
        node(
            "ring",
            "donut",
            "parts",
            title="支出构成",
            unit="元",
            items=[
                {"label": "生活", "value": 1800, "color": "violet"},
                {"label": "学习", "value": "{{edu}}", "color": "amber"},
                {"label": "出行", "value": 600, "color": "teal"},
            ],
        ),
        node("totals", "stack", "parts"),
        node(
            "sum", "stat", "totals", label="预算总额", value="{{2400+edu}}", unit="元"
        ),
        node(
            "share",
            "progress",
            "totals",
            label="学习占比",
            value="{{round(100*edu/(2400+edu))}}",
            max=100,
            unit="%",
        ),
        range_input("edu", "card", "学习预算", "edu", 0, 2000, 50, 650, "元"),
        node(
            "table",
            "table",
            "card",
            columns=["项目", "金额（元）"],
            rows=[["生活", "1800"], ["学习", "{{edu}}"], ["出行", "600"]],
        ),
    ],
)

REVIEW = example(
    "review",
    "声音知识自测",
    "学习与练习",
    "用翻面卡和一道小测验复习采样定理。",
    "book",
    "blue",
    "给我一张采样定理的复习卡，再出一道小测验。",
    "先试着回忆，再翻开卡片核对。下面的小测验会告诉你为什么。",
    [
        node(
            "card",
            "card",
            title="采样定理自测",
            subtitle="知识卡与即时反馈",
            icon="book",
            tone="blue",
        ),
        node("tabs", "tabs", "card", bind="tab"),
        node("memory", "tab", "tabs", label="复习卡"),
        node(
            "flip",
            "flashcard",
            "memory",
            front="理想带限信号的采样率要满足什么条件？",
            back="采样率至少是最高频率的两倍。实际工程中会预留过渡带。",
            bind="flipped",
        ),
        node("practice", "tab", "tabs", label="小测验"),
        node(
            "quiz",
            "quiz",
            "practice",
            question="最高频率为 4 kHz 时，以下哪种采样率高于理论下限？",
            options=["4 kHz", "6 kHz", "10 kHz"],
            answer=2,
            explanation="理论下限为 2 × 4 = 8 kHz，10 kHz 高于这个值。",
            bind="answer",
        ),
    ],
)

CONTRAST = example(
    "contrast",
    "文字对比度",
    "颜色与阅读",
    "选择前景色和背景色，实时比较相对亮度。",
    "palette",
    "rose",
    "想看两种颜色的文字对比度，调色时能同步预览吗？",
    "分别选中文字色和底色。预览和比值会一起更新，比值越高，两种颜色的相对亮度差异越大。",
    [
        node(
            "panel",
            "card",
            title="文字对比度",
            subtitle="相对亮度与配色",
            icon="palette",
            tone="rose",
        ),
        node(
            "preview",
            "vector",
            "panel",
            width=560,
            height=128,
            label="文字预览",
            background="{{bg}}",
            elements=[
                {
                    "shape": "text",
                    "x": 280,
                    "y": 74,
                    "textAnchor": "middle",
                    "fontSize": 35,
                    "fill": "{{fg}}",
                    "label": "Forma · 色彩与阅读",
                }
            ],
        ),
        node("colors", "grid", "panel", columns=2),
        node("fg", "color", "colors", label="文字色", bind="fg", default="#46355F"),
        node("bg", "color", "colors", label="背景色", bind="bg", default="#F2ECFA"),
        node(
            "ratio",
            "stat",
            "panel",
            label="对比度",
            value="{{fixed(contrast(fg,bg),2)}}",
            unit=": 1",
        ),
    ],
)

PIXELS = [24] * 10 + [24, 24, 232, 24, 24] + [24] * 10
SMOOTH = []
for i, v in enumerate(PIXELS):
    y, x = divmod(i, 5)
    local = [
        PIXELS[j * 5 + k]
        for j in range(max(0, y - 1), min(5, y + 2))
        for k in range(max(0, x - 1), min(5, x + 2))
    ]
    average = sum(local) / len(local)
    SMOOTH.append(
        "{{round(" + str(v) + "*(1-mix)+" + str(round(average, 5)) + "*mix)}}"
    )

KERNEL = example(
    "kernel",
    "图像平滑",
    "图像与色彩",
    "观察一个亮点如何被邻域平均分散。",
    "layers",
    "teal",
    "用像素热力图展示一个亮点经过均值滤波后的变化。",
    "原图中央是一颗亮点。提高混合比例，会把每个像素的灰度逐步换成周围 3 × 3 邻域的平均值。",
    [
        node(
            "panel",
            "card",
            title="像素平滑实验",
            subtitle="3 × 3 邻域平均",
            icon="layers",
            tone="teal",
        ),
        node("panes", "grid", "panel", columns=2),
        node(
            "source",
            "heatmap",
            "panes",
            label="原始灰度",
            columns=5,
            values=PIXELS,
            min=0,
            max=255,
            color="teal",
            showValues=True,
        ),
        node(
            "result",
            "heatmap",
            "panes",
            label="混合结果",
            columns=5,
            values=SMOOTH,
            min=0,
            max=255,
            color="teal",
            showValues=True,
        ),
        range_input("mix", "panel", "滤波混合比例", "mix", 0, 1, 0.05, 0.5, "", 2),
        node(
            "flow",
            "diagram",
            "panel",
            title="计算顺序",
            nodes=[
                {"id": "a", "label": "提取邻域"},
                {"id": "b", "label": "计算均值"},
                {"id": "c", "label": "混合灰度"},
            ],
            edges=[{"from": "a", "to": "b"}, {"from": "b", "to": "c"}],
        ),
    ],
)


def catalogue():
    nodes = [
        node(
            "catalog",
            "card",
            title="组件图鉴",
            subtitle="交互组件与排版示例",
            icon="layers",
        ),
        node("nav", "tabs", "catalog", bind="category"),
    ]

    def add(ident, kind, parent, **props):
        nodes.append(node(ident, kind, parent, **props))

    for key, title in (
        ("type", "排版"),
        ("controls", "控件"),
        ("graphs", "图表"),
        ("learn", "学习"),
    ):
        add(key, "tab", "nav", label=title)
    add("intro_section", "section", "type", title="文字与层次")
    add("head", "heading", "intro_section", text="色彩笔记", level=3)
    add("line", "row", "intro_section")
    add("mark", "icon", "line", name="palette", label="配色", tone="teal")
    add("pill", "badge", "line", text="对照示例", tone="violet")
    add(
        "words",
        "text",
        "intro_section",
        text="同一段内容可以由标题、正文、题注和标记组成。",
    )
    add("cap", "caption", "intro_section", text="题注适合补充单位、来源和阅读提示。")
    add("space", "spacer", "type", size=4)
    add("rule", "divider", "type")
    add(
        "note",
        "markdown",
        "type",
        text="**亮度**描述明暗。对于 8 位灰度，像素有 $2^8=256$ 个取值。",
    )
    add("q", "quote", "type", text="先改变一个变量，再比较两幅图。", by="实验记录")
    add("li", "list", "type", items=["固定照明条件", "只调整灰度", "比较观察结果"])
    add(
        "hint",
        "popover",
        "type",
        label="如何组合这些元素？",
        text="行容器横向排列，网格按列分配空间，纵向组按顺序堆叠。",
    )
    add(
        "doc",
        "link",
        "type",
        text="查看范围输入控件的文档",
        href="https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/range",
    )
    add("box", "grid", "controls", columns=2)
    add("name", "input", "box", label="样本名称", bind="sample", default="样本 A")
    add("when", "date", "box", label="记录日期", bind="date", default="")
    add(
        "s",
        "slider",
        "box",
        label="亮度",
        bind="level",
        min=0,
        max=255,
        step=1,
        default=128,
    )
    add(
        "copies",
        "number",
        "box",
        label="副本数",
        bind="copies",
        min=1,
        max=10,
        default=2,
    )
    add("color", "color", "box", label="标记色", bind="color", default="#8060aa")
    add(
        "step",
        "stepper",
        "box",
        label="迭代次数",
        bind="step",
        min=0,
        max=20,
        default=3,
    )
    add(
        "select",
        "select",
        "box",
        label="观察距离",
        bind="distance",
        options=["近", "中", "远"],
        default="中",
    )
    add(
        "rad",
        "radio",
        "box",
        label="通道",
        bind="channel",
        options=["R", "G", "B"],
        default="R",
    )
    add("sw", "toggle", "box", label="启用对照", bind="compare", default=True)
    add("ck", "checkbox", "box", label="已记录样本", bind="recorded", default=False)
    add(
        "mode",
        "segments",
        "controls",
        label="模式",
        bind="mode",
        options=["预览", "测量"],
        default="预览",
    )
    add(
        "score",
        "rating",
        "controls",
        label="清晰度评分",
        bind="score",
        max=5,
        default=3,
    )
    add(
        "memo",
        "textarea",
        "controls",
        label="观察笔记",
        bind="memo",
        placeholder="写下观察到的变化",
    )
    add(
        "feedback",
        "swatch",
        "controls",
        label="{{sample}}",
        color="{{rgb(level,level,level)}}",
        detail="{{hex(level,level,level)}}",
    )
    add("zero", "button", "controls", label="复位所有参数", action="reset")
    vals = [
        {"label": "紫", "value": 48, "color": "violet"},
        {"label": "蓝", "value": 32, "color": "blue"},
        {"label": "绿", "value": 20, "color": "teal"},
    ]
    add(
        "curve",
        "plot",
        "graphs",
        title="正弦曲线",
        xMin=0,
        xMax=6.28,
        yMin=-1.1,
        yMax=1.1,
        series=[{"label": "sin(x)", "expr": "sin(x)"}],
    )
    add("chartgrid", "grid", "graphs", columns=2)
    add("bars", "bars", "chartgrid", title="分项比较", items=vals)
    add("pie", "donut", "chartgrid", title="合计占比", items=vals)
    add("stacked", "segmented-bar", "graphs", title="色彩份额", items=vals, unit="%")
    add(
        "dots",
        "scatter",
        "graphs",
        title="测量散点",
        xLabel="样本序号",
        yLabel="强度",
        points=[
            {"x": i, "y": v, "label": "样本 " + str(i)}
            for i, v in enumerate([2, 4, 3, 6, 8, 7, 9], 1)
        ],
    )
    add("tiles", "grid", "graphs", columns=2)
    add(
        "heat",
        "heatmap",
        "tiles",
        label="强度矩阵",
        columns=4,
        values=[0, 3, 5, 2, 4, 8, 9, 3, 2, 5, 7, 2],
        color="teal",
        showValues=True,
    )
    add(
        "px",
        "matrix",
        "tiles",
        label="灰度阶梯",
        size=4,
        values=[i * 17 for i in range(16)],
    )
    add(
        "drawing",
        "vector",
        "graphs",
        label="矢量图形",
        width=300,
        height=70,
        elements=[
            {"shape": "circle", "cx": 110, "cy": 35, "r": 25, "fill": "violet"},
            {
                "shape": "rect",
                "x": 148,
                "y": 10,
                "width": 54,
                "height": 49,
                "rx": 9,
                "fill": "teal",
            },
        ],
    )
    add(
        "process",
        "diagram",
        "graphs",
        title="界面生成流程",
        nodes=[
            {"id": "a", "label": "模型描述"},
            {"id": "b", "label": "运行器"},
            {"id": "c", "label": "界面控件"},
        ],
        edges=[{"from": "a", "to": "b"}, {"from": "b", "to": "c"}],
    )
    add("learnstack", "stack", "learn")
    add("cards", "carousel", "learnstack", bind="slide")
    add("one", "slide", "cards", label="色带")
    add(
        "img",
        "image",
        "one",
        src="/media/palette.svg",
        alt="六色色带",
        caption="六种颜色组成的样本色带。",
    )
    add("two", "slide", "cards", label="表达式")
    add("code", "code", "two", language="表达式", code="rgb(gray, gray, gray)")
    add("metrics", "grid", "learnstack", columns=2)
    add("metric", "stat", "metrics", label="当前灰度", value="{{level}}", unit="/ 255")
    add(
        "prog",
        "progress",
        "metrics",
        label="相对亮度刻度",
        value="{{round(100*level/255)}}",
        max=100,
        unit="%",
    )
    add("math", "math", "learnstack", latex=r"I_{norm}=\frac{I}{255}")
    add(
        "facts",
        "table",
        "learnstack",
        columns=["8 位值", "含义"],
        rows=[["0", "黑"], ["128", "中间灰"], ["255", "白"]],
    )
    add(
        "flip",
        "flashcard",
        "learnstack",
        front="8 位可以表示多少个灰度？",
        back="256 个。",
        bind="flip",
    )
    add(
        "test",
        "quiz",
        "learnstack",
        question="哪个数对应白色？",
        options=["0", "128", "255"],
        answer=2,
        explanation="8 位灰度的最大值是 255。",
        bind="answer",
    )
    add("more", "details", "learnstack", title="展开学习步骤与记录")
    add(
        "steps",
        "steps",
        "more",
        items=[
            {"title": "调节", "text": "在控件页改变亮度。"},
            {"title": "核对", "text": "观察灰度值和色块。"},
        ],
    )
    add(
        "timeline",
        "timeline",
        "more",
        items=[
            {"label": "第一步", "title": "生成界面", "text": "模型输出组件。"},
            {"label": "第二步", "title": "保存交互", "text": "控件值写入对话。"},
        ],
    )
    add(
        "call",
        "callout",
        "learnstack",
        title="试一试",
        text="更改控件页的亮度，再返回这里检查指标。",
        tone="teal",
    )
    return example(
        "catalog",
        "组件图鉴",
        "组件与排版",
        "试用基础组件、图表与学习控件。",
        "layers",
        "violet",
        "把可以生成的组件放在一个交互图鉴里。",
        "可以在四个页签里逐一试用。这些组件都能由模型在新回答里组合。",
        nodes,
    )


STUDY = example(
    "study",
    "互动学习单",
    "学习与练习",
    "点击发送一个问题，或填写学习主题和时长后继续对话。",
    "book",
    "teal",
    "做一张学习单，可以用快捷按钮提问，也可以把填写的主题和学习时长发到对话里。",
    "点“举个例子”可以直接提问。也可以填写学习单，核对预览后发送。",
    [
        node("card", "card", title="互动学习单"),
        node(
            "quick", "button", "card",
            label="举个例子", icon="lightbulb", block=True,
            action="send", message="请举一个节奏的例子",
        ),
        node("divider", "divider", "card"),
        node(
            "plan", "form", "card",
            action="send", message="主题：{{trim(topic)}}\n时长：{{minutes}} 分钟",
        ),
        node(
            "topicInput", "input", "plan",
            label="学习主题", bind="topic", required=True,
            placeholder="例如：节奏、数学、英语",
        ),
        node(
            "duration", "number", "plan",
            label="学习时长（分钟）", bind="minutes",
            min=1, max=180, step=1, default=15, required=True,
        ),
        node("previewLabel", "caption", "plan", text="发送预览"),
        node(
            "preview", "text", "plan",
            text="主题：{{trim(topic) || '待填写'}}\n时长：{{minutes}} 分钟",
        ),
        node(
            "sendPlan", "button", "plan",
            label="发出学习单", icon="send", submit=True, block=True,
            disabled="{{!trim(topic) || minutes < 1 || minutes > 180}}",
        ),
    ],
)


OBSERVATORY = example(
    "observatory", "观测实验台", "学习与练习",
    "编辑观察清单、限制观测日期，或计时十二秒。",
    "layers", "blue",
    "做一张观测实验卡，包含可增删的清单、日期、两张并排的目标卡和倒计时。",
    "可以添加一项观察、选择观测日期，或开始一轮十二秒的计时。",
    [
        node("plan", "card", title="观测计划"),
        node("date", "date-picker", "plan", label="观测日期（1 月 10 日至 20 日）",
             bind="night", min="2027-01-10", max="2027-01-20", default="2027-01-15"),
        node("targets", "carousel", "plan", visibleItems=2, gap=8, bind="target", label="观测目标"),
        node("moon", "slide", "targets", label="月球"),
        node("moonCard", "card", "moon", title="月球"),
        node("moonTip", "text", "moonCard", text="观察明暗交界处的环形山。"),
        node("cluster", "slide", "targets", label="昴星团"),
        node("clusterCard", "card", "cluster", title="昴星团"),
        node("clusterTip", "text", "clusterCard", text="用双筒望远镜观察星团的轮廓。"),
        node("jupiter", "slide", "targets", label="木星"),
        node("jupiterCard", "card", "jupiter", title="木星"),
        node("jupiterTip", "text", "jupiterCard", text="比较几颗亮卫星的位置。"),
        node("log", "card", title="观察清单"),
        node("rows", "list", "log", editable=True, bind="checks", items=["露珠", "云影"]),
        node("clock", "card", title="观察十二秒"),
        node("timer", "countdown", "clock", seconds=12, bind="timerState"),
    ],
)


SENSORS = example(
    "sensors",
    "传感器监控台",
    "交互监控",
    "调整告警阈值，筛选设备，记录并提交逐台巡检备注。",
    "wave",
    "teal",
    "创建一个可以按告警状态筛选、添加设备和填写巡检备注的监控台。",
    "已创建动态传感器监控台，支持阈值联动、筛选、逐行调节与备注提交。",
    [
        node("proto", "protocol", "root", version=2),
        node(
            "app_state",
            "state",
            "root",
            values={
                "threshold": 60,
                "filter": "all",
                "draftName": "",
                "sensors": [
                    {
                        "id": "s1",
                        "name": "温度传感器",
                        "temperature": 42,
                        "note": "正常巡检",
                    },
                    {
                        "id": "s2",
                        "name": "压力传感器",
                        "temperature": 75,
                        "note": "需要复查",
                    },
                    {"id": "s3", "name": "湿度传感器", "temperature": 55, "note": ""},
                ],
            },
        ),
        node(
            "app_computed",
            "computed",
            "root",
            items=[
                {"name": "totalCount", "expr": "{{len(sensors)}}"},
                {
                    "name": "alertCount",
                    "expr": "{{count(sensors, s => s.temperature > threshold)}}",
                },
                {
                    "name": "visibleSensors",
                    "expr": "{{filter(sensors, s => filter === 'all' ? true : (filter === 'alert' ? s.temperature > threshold : s.temperature <= threshold))}}",
                },
                {"name": "hasVisible", "expr": "{{len(visibleSensors) > 0}}"},
            ],
        ),
        node(
            "root_card",
            "card",
            "root",
            title="环境监控中心",
            subtitle="共 {{totalCount}} 台 · 告警 {{alertCount}} 台",
        ),
        node("controls_row", "row", "root_card", gap="md", align="center"),
        node(
            "threshold_slider",
            "slider",
            "controls_row",
            label="报警阈值",
            min=20,
            max=100,
            step=5,
            unit="°C",
            value="{{threshold}}",
            on={"change": {"op": "set", "target": "threshold", "value": "{{$value}}"}},
        ),
        node(
            "filter_segments",
            "segments",
            "controls_row",
            label="设备筛选",
            options=[
                {"label": "全部", "value": "all"},
                {"label": "告警", "value": "alert"},
                {"label": "正常", "value": "normal"},
            ],
            value="{{filter}}",
            on={"change": {"op": "set", "target": "filter", "value": "{{$value}}"}},
        ),
        node("toolbar_row", "row", "root_card", gap="sm", align="center"),
        node(
            "draft_input",
            "input",
            "toolbar_row",
            label="新设备名称",
            placeholder="输入中文或型号…",
            value="{{draftName}}",
            on={"change": {"op": "set", "target": "draftName", "value": "{{$value}}"}},
        ),
        node(
            "add_btn",
            "button",
            "toolbar_row",
            label="添加设备",
            on={
                "click": [
                    {
                        "op": "if",
                        "test": "{{trim(draftName) !== ''}}",
                        "then": [
                            {
                                "op": "push",
                                "target": "sensors",
                                "item": {
                                    "id": "{{uid('s')}}",
                                    "name": "{{trim(draftName)}}",
                                    "temperature": 35,
                                    "note": "",
                                },
                            },
                            {"op": "set", "target": "draftName", "value": ""},
                        ],
                        "else": [{"op": "toast", "text": "请先输入设备名称"}],
                    }
                ]
            },
        ),
        node(
            "copy_btn",
            "button",
            "toolbar_row",
            label="复制摘要",
            variant="outline",
            on={
                "click": {
                    "op": "copy",
                    "text": "设备总数：{{totalCount}}，告警数：{{alertCount}}（阈值 {{threshold}}°C）",
                    "notice": "监控摘要已复制",
                }
            },
        ),
        node(
            "reset_btn",
            "button",
            "toolbar_row",
            label="恢复默认",
            variant="ghost",
            on={"click": {"op": "reset"}},
        ),
        {**node("empty_group", "group", "root_card"), "when": "{{!hasVisible}}"},
        node("empty_text", "text", "empty_group", text="当前筛选下暂无设备。"),
        {
            **node("list_stack", "stack", "root_card", gap="sm"),
            "when": "{{hasVisible}}",
        },
        node(
            "sensor_loop",
            "each",
            "list_stack",
            **{
                "in": "{{visibleSensors}}",
                "as": "sensor",
                "index": "i",
                "key": "{{sensor.id}}",
                "source": "sensors",
            },
        ),
        node(
            "sensor_card",
            "card",
            "sensor_loop",
            title="{{sensor.name}}",
            subtitle="当前读数：{{sensor.temperature}}°C",
        ),
        {
            **node(
                "badge_alert",
                "badge",
                "sensor_card",
                text="超出阈值",
                tone="rose",
                pill=True,
            ),
            "when": "{{sensor.temperature > threshold}}",
        },
        {
            **node(
                "badge_ok", "badge", "sensor_card", text="正常", tone="green", pill=True
            ),
            "when": "{{sensor.temperature <= threshold}}",
        },
        node(
            "sensor_slider",
            "slider",
            "sensor_card",
            label="模拟温度",
            min=0,
            max=100,
            step=1,
            unit="°C",
            value="{{sensor.temperature}}",
            on={
                "change": {
                    "op": "update",
                    "target": "sensors",
                    "byId": "{{sensor.id}}",
                    "patch": {"temperature": "{{$value}}"},
                }
            },
        ),
        node(
            "sensor_form",
            "form",
            "sensor_card",
            action="send",
            message="请分析设备「{{sensor.name}}」({{sensor.temperature}}°C)\n备注：{{sensor.note}}",
        ),
        node(
            "sensor_note_input",
            "input",
            "sensor_form",
            label="巡检备注",
            placeholder="输入备注后回车提交",
            required=True,
            value="{{sensor.note}}",
            on={
                "change": {
                    "op": "update",
                    "target": "sensors",
                    "byId": "{{sensor.id}}",
                    "patch": {"note": "{{$value}}"},
                }
            },
        ),
        node(
            "sensor_submit_btn",
            "button",
            "sensor_form",
            label="发起诊断",
            submit=True,
            disabled="{{!trim(sensor.note)}}",
        ),
        node(
            "sensor_delete_btn",
            "button",
            "sensor_card",
            label="移除",
            variant="ghost",
            on={
                "click": {"op": "remove", "target": "sensors", "byId": "{{sensor.id}}"}
            },
        ),
    ],
)


PHYSICS = example(
    "physics",
    "弹性碰撞沙箱",
    "物理与沙箱",
    "离线 2D Canvas 弹性碰撞实验室：点击画布投放小球，调节恢复系数与重力，支持状态持久化、刷新恢复与强制卸载重载。",
    "sparkles",
    "teal",
    "做一个离线运行的二维弹性碰撞物理沙箱，支持点击画布投放小球、调节恢复系数和暂停/恢复，并保存当前参数。",
    "下面是一个独立隔离运行的 `sandbox-app` 离线物理沙箱示例，通过服务端校验与指纹签核后才挂载，状态变更会自动落盘并在刷新后恢复。",
    [
        node("proto", "protocol", version=2),
        node(
            "collision_sim",
            "sandbox-app",
            title="2D 弹性碰撞物理沙箱",
            summary="点击画布或按钮投放小球，调节恢复系数与暂停状态；完全离线运行，状态自动持久化。",
            height=430,
            bind="simState",
            capabilities=["state", "resize"],
            initialState={
                "restitution": 0.9,
                "count": 8,
                "paused": False,
                "note": "{{literal}}",
            },
            html=(
                '<!-- {{literal}} -->'
                '<div class="sim-shell" data-sentinel="{{literal}}">'
                '<div class="sim-bar">'
                '<label class="sim-ctrl">恢复系数 <input id="eRange" type="range" min="0.4" max="1.0" step="0.05" value="0.90" /><span id="eVal">0.90</span></label>'
                '<span class="sim-stat">小球数：<strong id="ballCount">8</strong></span>'
                '<div class="sim-btns">'
                '<button id="dropBtn" type="button">投放小球</button>'
                '<button id="toggleBtn" type="button">暂停</button>'
                '<button id="resetBtn" type="button">重置</button>'
                '</div></div>'
                '<canvas id="stage" width="640" height="330"></canvas>'
                '</div>'
            ),
            css=(
                ":root{color-scheme:dark;}"
                "body{margin:0;background:#18181b;color:#ededed;font:13px/1.4 system-ui,sans-serif;}"
                ".sim-shell{display:flex;flex-direction:column;gap:8px;padding:10px;background:#212121;border-radius:10px;}"
                ".sim-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;}"
                ".sim-ctrl{display:flex;align-items:center;gap:6px;color:#d4d4d8;}"
                ".sim-stat{color:#a1a1aa;}.sim-stat strong{color:#38bdf8;}"
                ".sim-btns{display:flex;gap:6px;}"
                "button{background:#27272a;color:#ededed;border:1px solid #3f3f46;border-radius:6px;padding:4px 10px;cursor:pointer;}"
                "button:hover{border-color:#38bdf8;}"
                "canvas{width:100%;height:330px;display:block;background:#18181b;border-radius:8px;border:1px solid #2e2e33;cursor:crosshair;}"
            ),
            js=(
                "(function(){\n"
                "  const LITERAL_SENTINEL = '{{literal}}';\n"
                "  const canvas = document.getElementById('stage');\n"
                "  const ctx = canvas.getContext('2d');\n"
                "  const eRange = document.getElementById('eRange');\n"
                "  const eVal = document.getElementById('eVal');\n"
                "  const ballCountEl = document.getElementById('ballCount');\n"
                "  const dropBtn = document.getElementById('dropBtn');\n"
                "  const toggleBtn = document.getElementById('toggleBtn');\n"
                "  const resetBtn = document.getElementById('resetBtn');\n"
                "  const palette = ['#38bdf8','#34d399','#fbbf24','#f472b6','#a78bfa','#fb7185'];\n"
                "  const defaults = { restitution: 0.9, count: 8, paused: false, note: LITERAL_SENTINEL };\n"
                "  const saved = window.FormaSandbox && typeof window.FormaSandbox.getState === 'function' ? window.FormaSandbox.getState() : null;\n"
                "  const state = Object.assign({}, defaults, saved && typeof saved === 'object' ? saved : {});\n"
                "  let balls = [];\n"
                "  function persist() {\n"
                "    if (window.FormaSandbox && typeof window.FormaSandbox.saveState === 'function') {\n"
                "      window.FormaSandbox.saveState({ restitution: state.restitution, count: state.count, paused: state.paused, note: LITERAL_SENTINEL });\n"
                "    }\n"
                "  }\n"
                "  function syncUI() {\n"
                "    eRange.value = String(state.restitution);\n"
                "    eVal.textContent = Number(state.restitution).toFixed(2);\n"
                "    ballCountEl.textContent = String(state.count);\n"
                "    toggleBtn.textContent = state.paused ? '继续' : '暂停';\n"
                "  }\n"
                "  function makeBall(i, x, y) {\n"
                "    const r = 10 + (i % 4) * 3;\n"
                "    const angle = (i * 2.39996) % (Math.PI * 2);\n"
                "    const speed = 1.8 + (i % 5) * 0.4;\n"
                "    return { x: x ?? (44 + ((i * 63) % (canvas.width - 88))), y: y ?? (44 + ((i * 47) % (canvas.height - 88))), vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, r, m: r * r, color: palette[i % palette.length] };\n"
                "  }\n"
                "  function seedBalls() {\n"
                "    balls = [];\n"
                "    const n = Math.max(1, Math.min(40, Number(state.count) || 8));\n"
                "    state.count = n;\n"
                "    for (let i = 0; i < n; i++) balls.push(makeBall(i));\n"
                "    syncUI();\n"
                "  }\n"
                "  function step() {\n"
                "    const w = canvas.width, h = canvas.height, e = Number(state.restitution) || 0.9;\n"
                "    for (const b of balls) {\n"
                "      b.x += b.vx; b.y += b.vy;\n"
                "      if (b.x - b.r < 0) { b.x = b.r; b.vx = Math.abs(b.vx) * e; }\n"
                "      else if (b.x + b.r > w) { b.x = w - b.r; b.vx = -Math.abs(b.vx) * e; }\n"
                "      if (b.y - b.r < 0) { b.y = b.r; b.vy = Math.abs(b.vy) * e; }\n"
                "      else if (b.y + b.r > h) { b.y = h - b.r; b.vy = -Math.abs(b.vy) * e; }\n"
                "    }\n"
                "    for (let i = 0; i < balls.length; i++) {\n"
                "      for (let j = i + 1; j < balls.length; j++) {\n"
                "        const a = balls[i], b = balls[j];\n"
                "        const dx = b.x - a.x, dy = b.y - a.y, dist = Math.hypot(dx, dy), minD = a.r + b.r;\n"
                "        if (dist > 0 && dist < minD) {\n"
                "          const nx = dx / dist, ny = dy / dist, ov = (minD - dist) * 0.5;\n"
                "          a.x -= nx * ov; a.y -= ny * ov; b.x += nx * ov; b.y += ny * ov;\n"
                "          const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;\n"
                "          if (vn < 0) {\n"
                "            const imp = (-(1 + e) * vn) / (1 / a.m + 1 / b.m);\n"
                "            a.vx -= (imp / a.m) * nx; a.vy -= (imp / a.m) * ny;\n"
                "            b.vx += (imp / b.m) * nx; b.vy += (imp / b.m) * ny;\n"
                "          }\n"
                "        }\n"
                "      }\n"
                "    }\n"
                "  }\n"
                "  function draw() {\n"
                "    ctx.clearRect(0, 0, canvas.width, canvas.height);\n"
                "    ctx.strokeStyle = 'rgba(255,255,255,0.06)';\n"
                "    for (let x = 40; x < canvas.width; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke(); }\n"
                "    for (let y = 40; y < canvas.height; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke(); }\n"
                "    for (const b of balls) { ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fillStyle = b.color; ctx.fill(); }\n"
                "  }\n"
                "  function loop() { if (!state.paused) step(); draw(); requestAnimationFrame(loop); }\n"
                "  function dropBall(x, y) {\n"
                "    if (balls.length >= 40) return;\n"
                "    balls.push(makeBall(balls.length, x, y));\n"
                "    state.count = balls.length;\n"
                "    syncUI();\n"
                "    persist();\n"
                "  }\n"
                "  dropBtn.addEventListener('click', function() { dropBall(); });\n"
                "  canvas.addEventListener('click', function(ev) {\n"
                "    const rect = canvas.getBoundingClientRect();\n"
                "    const sx = (ev.clientX - rect.left) * (canvas.width / rect.width);\n"
                "    const sy = (ev.clientY - rect.top) * (canvas.height / rect.height);\n"
                "    dropBall(sx, sy);\n"
                "  });\n"
                "  eRange.addEventListener('input', function() { state.restitution = Number(eRange.value); syncUI(); persist(); });\n"
                "  toggleBtn.addEventListener('click', function() { state.paused = !state.paused; syncUI(); persist(); });\n"
                "  resetBtn.addEventListener('click', function() { Object.assign(state, defaults); seedBalls(); persist(); });\n"
                "  if (window.FormaSandbox && typeof window.FormaSandbox.onReset === 'function') {\n"
                "    window.FormaSandbox.onReset(function(next) { Object.assign(state, defaults, next && typeof next === 'object' ? next : {}); seedBalls(); });\n"
                "  }\n"
                "  seedBalls();\n"
                "  requestAnimationFrame(loop);\n"
                "})();"
            ),
        ),
    ],
)

EXAMPLES = {
    e["key"]: e
    for e in (
        WAVE,
        GRAY,
        BELL,
        BEZIER,
        BUDGET,
        REVIEW,
        CONTRAST,
        KERNEL,
        STUDY,
        OBSERVATORY,
        SENSORS,
        PHYSICS,
        catalogue(),
        example(
            "styles",
            "官网样式图鉴",
            "组件与排版",
            "对照浏览排版、图表、动效、媒体和行程组件。",
            "layers",
            "teal",
            "把网页生成式界面支持的样式做成一本可操作的图鉴。",
            "点选页签可直接体验各类样式。行程与媒体页使用本地示例数据。",
            stylebook(node),
        ),
    )
}
