# Forma · 对话里的生成式 UI

> 本仓库 fork 自 [Jackzhang144/forma-generative-ui](https://github.com/Jackzhang144/forma-generative-ui)（`8880e5a`），在保持原版 NDJSON v1 协议和历史会话兼容的前提下，添加了**声明式响应式 DSL v2 运行时**、**隔离离线沙箱应用（`sandbox-app`）**、**生成后分级验证器与 1-shot 修复**、**受控生命周期调度器（`lifecycle`）**、**带行为断言的 Recipes**、**图面直驱与卡片内工具调用**以及**多供应商与多模态附件**。

向模型提一个问题，它可以回一段话，也可以直接生成一个自带状态、派生计算、动态列表、实时图面联动、受控定时器/监听、本地工具回填或独立 Canvas 沙箱的微型交互应用。打开回答的检查器，可以从模型交付的组件描述、服务端分级校验覆盖报告，一直看到 Web Worker 的运行态结果和本地保存的控件值。

![拖动角度滑块，模型绘制的灯塔光束随之旋转](docs/assets/lighthouse-drag.gif)

GPT-6.2 Sol 写出了这座灯塔、海浪和光束的 SVG 路径。动图录自实际组件：滑块从 25° 拖到 5°，再调到 62° 并回到起点，浏览器每次只更新光束的角度。[查看静态 SVG](docs/assets/lighthouse.svg) · [阅读原版实现原理](docs/chatgpt-generative-ui.md#模型怎样自己画-svg) · [DSL v2 设计方案](docs/dsl-v2-plan.md) · [v3 架构契约与计划](docs/forma-v3-plan.md)

---

## 本 fork 添加的功能

| 方向 | 原仓库边界 | 本 fork 新增能力 |
| --- | --- | --- |
| **通用动态组件树** | 仅支持标量控件绑定与写死的纯文本 `EditableList`（最多 64 行），无法按结构化数据动态渲染/删改任意组件树，且难以跨区联动。 | 引入 `protocol(version: 2)`、`state`、`computed`、`each`（稳定 `key`）、`when` 与 `group`，配合原子多步动作（`set / toggle / push / update(byId\|where) / remove(byId\|where) / reset / if / copy / openUrl / send / toast`）与 128 KB 事务性 JSON 状态持久化；单步校验失败整笔回滚。 |
| **独立离线沙箱应用（`sandbox-app`）** | 仅能组合内置组件或静态 SVG，无法运行自定义 2D Canvas 物理循环、画板或小游戏。 | 新增 `sandbox-app` 组件与独立 `/sandbox/runner.html`（隔离 CSP：`connect-src 'none'`、无 `allow-same-origin`、零 `eval`/外链）；源码与 `initialState` 80 KB 字面直通；必须通过跨端 SHA-256 源码指纹与必检门控才挂载；首版最小权限桥限于 `["state", "resize"]`，支持运行/源码切换、暂停卸载、重载与重置状态。 |
| **生成后分级验证与版本隔离** | 流式收完节点即直接展示，复杂交互或语法错需人工肉眼排查；重试复用同 ID 易发生旧 PATCH 覆写。 | 新增 Tier 0/1/2 分级验证器（常驻 Node 校验进程 + `new vm.Script` 纯编译不执行 + 诚实 `pass/fail/skipped` 覆盖报告）与有界 1-shot 自动修复，并在检查器展示校验结果；消息表新增持久化 `revision` 版本号，`PATCH /state` 过期返回 `409 stale_revision` 且不锁新提交；过期 `callTool` 立即中止后续 `send`；长会话 `context_for()` 采用 SQL 窗口下推。 |
| **编写指南与带行为断言的 Recipes** | 仅有平铺组件清单，缺少选型规范与反例提醒。 | 新增 `server/recipes/` 编写指南 `guide.json` 与 6 套领域 Recipe（监控 CRUD、斜抛 SVG、复习卡、预算筹备、工具工作台、Canvas 碰撞沙箱），每套自带可执行行为断言；按意图加权检索注入（闲聊 0 字符），并扩展 `lookup` 支持 `sandbox` / `guide:authoring` / `recipe:<id>`。 |
| **受控生命周期调度器（`lifecycle`）** | 仅 `plot` 与 `countdown` 有特例计时，无法声明通用监听、防抖或定时步进。 | 新增根级元数据 `lifecycle`（`onMount` / `watches` / `timers`）与 `src/scheduler.js`：`persistedState` + `ephemeralState` 双层单源合并、`mountGeneration` 代际隔离（流式与历史回看默认不重跑副作用，重置/重试/切页立刻失效旧句柄）、同步深度 ≤ 3 + 滑动时间窗异步防环、`document.hidden` 自动暂停与 `$dt <= 0.25s` 钳制，自动事件统一禁止 `send` / `openUrl` / `copy`。 |
| **表达式、图面直驱与卡片内工具** | 仅支持基础算术与三元表达式；`plot-surface` 无法联动回写；卡片内无法直接调用本地工具。 | 受限 AST 求值器新增集合高阶函数、词法箭头与纯只读 Array/String 白名单，支持 `t` 等时间变量与 SVG XML 实体解码；`plot-surface` 支持拖拽/点选回写 `bind / xBind / yBind`；支持 `callTool` / `openEntityDetail`（内置 `clock_convert`、`unit_convert`、`dataset_query`）。 |
| **多供应商、多模态与测试基线** | 仅支持 OpenAI / DeepSeek，基础单测较少。 | 57 个组件正式 `schema.json` 校验；支持 **OpenAI、DeepSeek、Anthropic、Gemini、Ollama** 五家供应商与多模态附件上传（每轮最多 4 个）；提供独立嵌入式 SDK（[sdk/README.md](sdk/README.md)），配套 Python **111** 项、Node **97** 项（含 INV-1~INV-6 性质测试）、真实 Edge DOM 回归 **4** 项、真实 Edge v3 八入口 E2E **8** 项及可复现基准 `tests/bench_forma.mjs`。 |

---

## 在本机运行

需要 Python 3.9 或更新版本。仓库已附带打包好的前端产物、字体和 14 个内置示例，首次试用只需三条命令：

```sh
git clone https://github.com/whycantiusemyname/forma-generative-ui.git
cd forma-generative-ui
python3 serve.py
```

打开 [本机工作台](http://127.0.0.1:8765/)（若 8765 端口被占用，可改用 `--port 8766`）。14 个内置示例均可离线打开并持久化状态；发送新问题生成回答需要配置 API 密钥。

| 想看什么 | 动手做一次 |
| --- | --- |
| [弹性碰撞沙箱（`sandbox-app`）](http://127.0.0.1:8765/#example-physics) | **独立隔离沙箱示例**：点击画布或按钮投放小球、调节恢复系数、体验暂停/卸载与重载，刷新页面核对状态持久化恢复。 |
| [传感器监控台（DSL v2）](http://127.0.0.1:8765/#example-sensors) | **纯 DSL v2 示例**：拖动告警阈值、筛选告警行、行内改温/增删节点、一键复制巡检摘要，刷新后核对整份结构化状态恢复。 |
| [观测实验台](http://127.0.0.1:8765/#example-observatory) | 勾选、筛选或删除清单行，横滑浏览天体卡，或在倒计时运行中刷新页面。 |
| [互动学习单](http://127.0.0.1:8765/#example-study) | 点击“举个例子”直接提问，或填好主题与分钟数，点“发出学习单”发送预览中的两行文字。 |
| [灰度与半调](http://127.0.0.1:8765/#example-gray) | 拖动灰度滑块，对比连续色块与黑白网点，再刷新观察数值是否保留。 |
| [波形与振幅](http://127.0.0.1:8765/#example-wave) | 切换正弦波和方波，调节频率，观察曲线。 |
| [组件图鉴](http://127.0.0.1:8765/#example-catalog) | 试用排版、控件、图表和学习组件。 |
| [网页样式图鉴](http://127.0.0.1:8765/#example-styles) | 切换主题、图表样式、弹层，或选择示例行程。 |

服务仅监听回环地址。聊天、附件元数据与控件值保存在仓库内的 `.data/forma.sqlite3`，该目录由 Git 忽略。更换端口或数据目录可运行 `python3 serve.py --port 8766 --data-dir .data/experiment`。

---

## 配置 API 密钥

内置示例可离线使用。生成新回答需配置至少一家模型服务（默认环境变量优先于 `.env`）：

| 服务（`FORMA_PROVIDER`） | 密钥变量 | 默认模型 | 可选覆盖变量 |
| --- | --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | `gpt-6.2-sol` | `OPENAI_BASE_URL`、`OPENAI_MODEL` |
| `deepseek` | `DEEPSEEK_API_KEY` | `deepseek-flash` | `DEEPSEEK_MODEL`（如 `deepseek-v4-pro`） |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-sonnet-4-5` | `ANTHROPIC_BASE_URL`、`ANTHROPIC_MODEL` |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` | `GEMINI_BASE_URL`、`GEMINI_MODEL` |
| `ollama` | `OLLAMA_API_KEY`（本地可留空） | `qwen2.5:14b` | `OLLAMA_BASE_URL`、`OLLAMA_MODEL` |

### 方式一：本地 `.env` 文件（推荐）

复制仓库根目录的 [`.env.example`](.env.example) 为 `.env` 并填写对应密钥（`.env` 已被 Git 忽略，密钥仅由 Python 服务端读取）：

```dotenv
FORMA_PROVIDER=openai
OPENAI_API_KEY=在这里粘贴你的密钥
```

保存后启动或重启 `python3 serve.py`。

### 方式二：环境变量

在 macOS / Linux 中：

```sh
export FORMA_PROVIDER=deepseek
read -rs DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY
python3 serve.py
```

在 Windows PowerShell 中可通过 `$env:FORMA_PROVIDER="openai"`、`$env:OPENAI_API_KEY="..."` 或系统“用户环境变量”设置后运行 `python serve.py`。

**服务选择规则**：显式指定 `FORMA_PROVIDER` 时严格使用该服务；省略时，仅有 DeepSeek 密钥会选 DeepSeek，其余情况默认 OpenAI。

---

## 联网搜索、多模态附件与卡片工具

- **联网搜索**：输入框旁的地球按钮支持“自动判断 / 始终联网 / 关闭联网”。OpenAI 与 DeepSeek 走各自官方 Responses 网页检索工具；若在不支持强制联网的供应商下选择“始终联网”，服务端会在发起上游请求前直接返回明确提示，避免浪费生成。[两端同题实测](docs/web-search.md)
- **多模态附件**：点击输入框左侧回形针按钮可附加最多 4 个文件（图片、纯文本、CSV/TSV、JSON、Markdown 等），展示服务端解析摘要并在发送时携带 `attachmentIds`；回答内按钮、表单与重试会保留当前草稿与附件。
- **卡片内工具调用**：服务端暴露 `GET /api/tools` 与 `POST /api/tools/execute`，生成卡片可通过 `callTool` 直接执行内置的 `clock_convert`（时区换算）、`unit_convert`（单位换算）、`dataset_query`（结构化分组聚合）并将结果写回卡片状态。

---

## 推荐试玩的“许愿式” GenUI 提问

配置好模型后，可以直接用自然语言测试 DSL v2 的动态状态与跨区联动能力（无需任何组件提示）：

- `给我做一个能上手调的斜抛打靶小实验，我想自己试不同角度、初速度和风速，顺手把每次试射记下来对比哪次打得最准。`
- `月底我要组一场 15 人的周末露营，总预算 3000 块，帮我做个能随时增删物资、改数量和单价、自动算人均和超支提醒的筹备板。`
- `我老搞混贝叶斯公式和假阳性率，别光讲道理，给我做个能自己调患病率和检测准确率、顺便出几道直觉陷阱题考我的互动学习台。`

---

## 修改项目与运行测试

前端源码在 `src/`，协议、生成服务、工具与存储在 `server/`。修改前端源码后需重新构建产物；修改 Python 后重启服务即可。

```sh
npm ci
npm run build
```

运行完整验证套件：

```sh
python3 -m unittest discover -s tests
node --test tests/*.test.mjs
node tests/browser-dom-regression.mjs   # 需本机已安装 Edge/Chrome
node tests/browser-v3-e2e.mjs           # 需本机已安装 Edge/Chrome（v3 八入口 E2E）
node tests/bench_forma.mjs              # 可复现本地微基准
```

---

## 文档与许可

- [v3 架构契约与实施计划](docs/forma-v3-plan.md) · [DSL v2 架构与协议方案](docs/dsl-v2-plan.md) · [嵌入式运行时 SDK](sdk/README.md)
- [原版生成式 UI 技术文档](docs/chatgpt-generative-ui.md) · [六组实测与缺口清单](docs/generative-ui-capabilities.md)
- [维护说明](AGENTS.md) · [MIT 许可](LICENSE) · [前端依赖的许可声明](public/assets/THIRD-PARTY.txt) · [网页外壳图标出处](https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/icons-d505e2c5d3a73c38.svg)
