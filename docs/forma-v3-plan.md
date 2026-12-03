# Forma v3 架构演进契约与分阶段并行实施计划（第 3 版 · 终审定稿）

> **状态**：已全部吸收 Astra High 二轮终审的 **3 项 Blocker**、**3 项 Should Fix** 与 **4 项工程挑战签收口径**；**正式启动 Phase 3-0 → Wave 1（3 路零冲突并行）→ 主控集成端到端终验 → Wave 2**。
> **基线提交**：`main @ f8948d6`。
> **核心目标**：从「能生成交互式组件」演进为「**先核验再交付、跨重试/修复不串状态、过期调用链干净终止**」的可靠交互应用生成。

---

## 1. 终审收口的三条核心接口（Phase 3-0 主控前置冻结）

在任何 Wave 1 并行 worktree 开工前，主控在 **Phase 3-0** 一次性冻结并落库以下三条跨端契约，消除合并后的所有接缝：

### 接口 1：持久化内容版本号（`revision`）与事务型 `409`
- **服务端（`server/store.py` + `serve.py` + `server/generation.py`）**：
  - `messages` 表新增两列（含存量 SQLite 自动 `ALTER TABLE` 迁移）：
    - `revision INTEGER NOT NULL DEFAULT 1`
    - `verify TEXT NOT NULL DEFAULT ''`
  - **递增时机**：手动重试（`start_turn(..., retry=...)`）与自动修复清空产物（`reset_reply_for_repair()`）均在同一事务内 **`revision = revision + 1`**，并同时清空 `text`、`nodes`、`state = '{}'`、`verify = ''` 与 `message_views`；`start` / `repair` / `linked` / `finish` SSE 事件均携带最新 `revision`。
  - **`PATCH /api/messages/<mid>/state`**：请求体支持可选整数 `revision`（旧客户端不传则兼容，前端新版本始终携带）。`change_state()` 在 `BEGIN IMMEDIATE` 事务内校验 `expected_revision == row["revision"]`；不等则抛出 `StaleRevisionError`，HTTP 返回 **`409`**（`{"code": "stale_revision", "revision": current_revision, "error": "..."}`），**绝不修改数据库**。
- **前端（`src/api.js` + `src/app.jsx`）**：
  - `pending` / `inflight` / `rejected` / `localStorage("forma.pending.<mid>")` 均绑定 `revision`。
  - `outstanding(mid, revision)` 仅合并与当前 `revision` 匹配的待落盘补丁；重试或自动修复触发 `revision` 递增时调用 `discardState(mid, newRevision)` 清理旧版本缓存。
  - 收到 `409 stale_revision` 时静默丢弃旧版本补丁，**绝不写入 `rejected`，绝不锁死新版本的发送/表单提交按钮**。

### 接口 2：沙箱运行门控契约（`verify` 报告 + 确定性 `sourceHash`）
- **跨端确定性源码指纹（`server/sandbox_contract.py` + `src/sandbox-contract.js`）**：
  - 双端实现字节级一致的 `sandbox_source_hash(node)` / `sandboxSourceHash(node)`（对 `{id, html, css, js, initialState, bind, capabilities}` 做键排序紧凑 JSON 后取 UTF-8 SHA-256 十六进制串）。
- **唯一准许运行判据（`canRunSandboxApp(message, node)`）**：
  - 仅当以下条件**全部成立**时才挂载 `runner.html` iframe：
    1. `message.status` 为 `"done"` 或 `"example"`（显式覆盖内置 `#example-physics`）；
    2. `message.verify` 存在且 `verify.ok === true`、`verify.revision === (message.revision ?? 1)`；
    3. `verify.blocking` 为空数组；
    4. `verify.coverage.static === "pass"` 且 `verify.coverage.sandboxCompile === "pass"`（缺 Node 导致 `sandboxCompile === "skipped"` 时**禁止运行**）；
    5. 若该回答同时包含 DSL v2 动态构造（`verify.hasDslDynamic === true`），则 `verify.coverage.defaultEval === "pass"` 同样为必检项；
    6. `verify.sourceHashes[node.id] === sandboxSourceHash(node)`（源码指纹精确匹配）。
  - 任意一项不满足（流式中、缺报告、必检跳过、旧 revision、修复换源码指纹不匹配、存在阻断诊断）→ **绝不挂载 iframe**，只展示状态原因 + 诊断列表 + 只读源码视图。
- **80 KB 字节预算与字面直通（Phase 3-0 完成，不留分工真空）**：
  - `server/schema.json` 新增 `sandbox-app` 正式 Schema。
  - `server/generation.py`：普通节点继续维持 `len(store.encode(props)) <= 24000`（Python 字符数，不改变存量中文回答接受范围）；仅 `sandbox-app` 放宽为 `len(store.encode(props).encode("utf-8")) <= 80000`（UTF-8 字节），且禁止 `preview` 阶段产出 `sandbox-app`。
  - `src/runtime-core.js`：`sandbox-app` 的 `html` / `css` / `js` / `initialState` 标记为 **literal-only**，跳过 `resolveTemplate()` 与 64,000 字符表达式输出预算；`server/store.py` 与 `src/runtime-core.js` 均将含 `sandbox-app` 的回答判为 `protocolVersion = 2`。

### 接口 3：过期工具动作链终止契约（`src/host-actions.js` + `src/widgets.jsx`）
- `callTool()` 显式返回 `{ status: "superseded" | "success" | "error" | "confirmation_required" }`；当工具槽被后发调用取代、或 `isStale?.()`（回答切换 / `revision` 变化 / `reset()` / 卸载）为真时，返回 `{ status: "superseded" }` 且不发布任何补丁或提示。
- `runHostOps()` 在每一步前检查 `isStale?.()`，并在 `callTool` 返回 `superseded` 时**立刻中止该动作链的剩余所有宿主操作**（后续 `send` / `copy` / `openUrl` / `toast` 一律不执行）。

---

## 2. 分阶段排期与范围

### Phase 3-0（主控串行前置，单次干净提交）
1. 落地上述三条核心接口（`revision` + `409`、`sandbox-app` Schema / 80 KB 字节预算 / literal-only / `sandbox_contract`、过期工具链终止）；
2. 修复全部 4 处已实测的双端不一致反例：
   - **反例 1**：[runtime-core.js](file:///D:/GenUI/src/runtime-core.js#L197) `validName` 对齐 [store.py](file:///D:/GenUI/server/store.py#L243) `KEY` 正则 `/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/`（拒收 `a.b`）；
   - **反例 2**：[runtime-core.js](file:///D:/GenUI/src/runtime-core.js#L555) 字符串 4,000 上限改用 `codePointLength`（与 Python `len()` 统一为 Unicode 码点，对齐 2,001 emoji）；
   - **反例 3**：[store.py](file:///D:/GenUI/server/store.py#L273) `valid_json` 嵌套对象键长增加 `len(k) <= 128`（与 JS 统一拒收 129 字符嵌套键）；
   - **反例 4**：双端统一明确区分 `writableKeys`（DSL 动作与一般 JSON 可写键）与 `activityKeys`（`countdown` / 可编辑 `list` 的活动专用键，无 `bind` 时隐式取 `node.id`；`persistableKeys = writableKeys ∪ activityKeys`），消除两端“谁可写”的定义歧义；
3. 补齐 Phase 3-0 回归测试（含 `callTool → send` 乱序测试、旧 `revision` PATCH 409 两类时序测试、4 处反例回归）并确保全绿。

### Wave 1（三路纯零文件冲突并行 `worktree`）
- **W1 · `sandbox-app` 运行壳与独立 runner**：`/sandbox/runner.html`（独立 CSP：`connect-src 'none'`）、`<SandboxApp>` 运行门控 + 最小权限桥（首版硬限定 `["state", "resize"]`）+ 强制卸载/重载/重置状态 + 源码视图 + 独立单测与服务端 CSP 单测；
- **W2 · Authoring Guide & 带行为断言的 Recipes**：`server/recipes/`（`guide.json` + 6 套含“初态 → 操作 → 可观察结果/容差”断言的 Recipe）、`server/recipes.py`、`server/catalog.py`、`server/protocol.txt`、`tests/test_recipes.py`；
- **W3 · 分级 Verifier + 性质/不变量测试网 + SQL 窗口优化与微基准**：`server/verifier.py`、`server/verify_runtime.mjs`、`server/generation.py`（接 Tier 0/1/2 + 1-shot 修复 + `context_for()` SQL 窗口下推）、`src/inspector.jsx`、`tests/test_verifier.py`、`tests/invariants.test.mjs`、`tests/test_invariants.py`、`tests/bench_forma.mjs`。

### Wave 1 主控收口集成与真实入口终验
合并 W1 + W2 + W3 后，主控完成：
1. 在 `src/widgets.jsx` 挂载 `<SandboxApp>`（走 `canRunSandboxApp(message, node)` 真实门控，不手工传 `verified=true`）；
2. 在 `server/reading.py` 补 `sandbox-app` 文字版；在 `server/examples.py` 挂入 `#example-physics` 并在 `store.py` 入库/刷新时调用真实 `verifier` 生成带 `sourceHashes` 的报告；
3. 运行 `npm run build`，执行全量 Python + Node + 真实 Edge 端到端验收，必须全部打通以下 **5 条真实入口**：
   - 生成完成（先验后跑、混合回答双检）
   - 内置示例 `#example-physics`（`status === "example"` 可运行 + 状态持久化 + 刷新恢复 + 强制卸载/重载）
   - 缺 Node 降级（`sandboxCompile: "skipped"` 时拒绝运行并显式说明）
   - 修复/重试换源码（旧 `revision` PATCH 返回 `409` 且不锁新提交；旧指纹报告不放行新源码）
   - 过期工具链不发消息（`callTool → send` 乱序 / 重置 / 切换回答）

### Wave 2（Wave 1 全绿终验后独立启动，P1）
- `lifecycle` + `src/scheduler.js`：沿用已冻结的三条所有权契约（`persistedState` + `ephemeralState` 单源合并、`mountGeneration` 代际语义、时间窗异步防环与自动事件受限权限集 `onMount`/`watches`/`timers` 禁 `send`/`openUrl`/无手势 `copy`），以假时钟测试验证 `tick → 用户编辑 → 旧工具结果返回 → 重置 → 切换回答`。

---

## 3. 安全红线与四项独立可验证保证

1. **宿主 CSP 零降级**：[serve.py](file:///D:/GenUI/serve.py#L41) 维持 `script-src 'self'`，仅新增 `frame-src 'self'`。
2. **沙箱四项独立可验证保证**：
   - **网络策略**：`/sandbox/runner.html` 返回独立 CSP（`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; media-src data: blob:; worker-src 'none'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'`）+ 静态外链扫描拦截；
   - **源隔离**：`<iframe src="/sandbox/runner.html" sandbox="allow-scripts" referrerpolicy="no-referrer">`（无 `allow-same-origin` / `allow-top-navigation` / `allow-popups` / `allow-forms`）；
   - **异常与无响应恢复**：捕获 `error` / `unhandledrejection` 回传，对同步死循环提供宿主「停止/卸载」「重载」「重置状态」直接销毁重建 iframe；
   - **服务端零执行**：Tier 2 的 Node `new vm.Script(js)` **只编译不执行**。
3. **验证器空宿主**：任何验证路径绝不触发真实 `send` / 剪贴板 / `openUrl` / 有副作用工具调用。
4. **构建纪律**：并行 worktree 不提交 `public/assets/*`，主控合并后统一构建验证。

---

## 4. 工程挑战签收口径与不变量证据登记表

### 4.1 四个激进目标的实测签收口径
| 目标 | 签收口径 |
|---|---|
| **性能（100×）** | 在 W3 实现 `context_for()` SQL 窗口下推（先断言与旧实现产出模型上下文完全一致，再在 `tests/bench_forma.mjs` / Python 基准报告 24 条与 10,000 条消息下的冷/热 p50/p95 与实测提速倍数），并同步基准 `compileIR`、`evaluateTree`、Tier 1 Verifier（冷启 vs 常驻）与首可用控件耗时。 |
| **代码瘦身（减半）** | 留待独立分支实验，不混入 v3；届时先冻结基线、手写生产代码分母、旧回答夹具与读屏行为。 |
| **历史 Bug → 性质测试** | 建立可核对分母清单：**修复提交 → 原失败输入 → 性质/真实入口测试 → 修复前失败记录**；纯逻辑走确定性种子性质测试，中文 IME / 物理回车保留真实 Edge 回归，5 供应商续轮保留契约测试。 |
| **隐式不变量与证明** | 逐条标注证据级别：**已有反例 / 给定边界穷举 / 随机检验通过 / 已证明**（见下表）。 |

### 4.2 不变量登记表（含证据级别）
| ID | 不变量 | 显式前提 | 证据级别 | 已知反例 / 处理 |
|---|---|---|---|---|
| **INV-1** | **双端键集同构**：`writableKeys` 与 `activityKeys`（含 `persistableKeys`）双端严格相等 | 合法节点类型声明 | 已有反例 → Phase 3-0 修复后随机+边界对照 | 反例 1：`bind:"a.b"`；反例 4：无 `bind` `countdown` 隐式 ID → Phase 3-0 统一双集定义 |
| **INV-2** | **双端 JSON 合法性同构**：码点 ≤ 4,000、嵌套键码点 ≤ 128、深度 ≤ 6、保留字集合一致 | 任意 Unicode 与 JSON 值 | 已有反例 → Phase 3-0 修复后随机检验 | 反例 2：2,001 emoji；反例 3：129 字符嵌套键 → Phase 3-0 全部对齐 |
| **INV-3** | **事务型 PATCH 契约**：(a) 同 `revision` 写不同字段合并保留；(b) 同 `revision` 写同字段按串行后提交生效；(c) 旧 `revision` 必返 `409` 且 DB 不变；(d) 请求体 > 128 KB 或合并后 > 128 KB 必返 `400` 且 DB 不变 | `BEGIN IMMEDIATE` 事务 + 协议版本一致 | 给定边界穷举 + SQLite 真实事务测试 | 修正原过强并发断言，拆出 4 条可测子句 |
| **INV-4** | **动作原子性与 JSON 无损性**：`executeAction` 失败零补丁零 `hostOps`；成功则 `JSON.parse(JSON.stringify(patch))` 恒等 | 随机状态与动作序列 | 随机检验（500+ 确定性种子） | 覆盖 B1/M1/M2 |
| **INV-5** | **沙箱源码无损与准入闭环**：含中文/`{{literal}}`/近 80 KB 源码经全链路字节级恒等；`canRunSandboxApp` 未通过则绝不挂载；iframe 无 `allow-same-origin` 且 `connect-src 'none'` | 有效 `sandbox-app` 节点 | 字节往返单测 + 5 入口真实 Edge 验收 | 覆盖 `example`、缺 Node、修复换源码 |
| **INV-6** | **修复有界性与过期调用链终止**：每轮至多 1 次自动修复；旧 `callTool` 晚到/重置/切页必终止后续 `send` 等宿主操作 | 2~3 路异步完成全排列 + 模拟流 | 固定路数全排列穷举 + 模拟流测试 | 反例：旧 `callTool → send` 仍发消息 → Phase 3-0 修复 |

---

## 5. Wave 1 零冲突并行 Worktree 分工（已消除真空区）

| Worktree | 独占文件范围 | 独立验收门槛 |
| :--- | :--- | :--- |
| **W1 · `sandbox-app` 运行壳与 runner** | `public/sandbox-runner.html`（新建）、`src/sandbox-app.jsx`（新建）、`src/sandbox-app.css`（新建）、`serve.py`（仅新增 `/sandbox/runner.html` 与宿主 `frame-src 'self'`）、`tests/sandbox-app.test.mjs`（新建）、`tests/test_sandbox_server.py`（新建） | 宿主保持 `script-src 'self'`；runner 返回独立 CSP；`<SandboxApp>` 严格走 `canRunSandboxApp(message, node)`（测试覆盖 6 种拒绝原因 + 允许路径）；首版仅放行 `["state","resize"]`；`resize`/`saveState` 不重编译；提供运行/源码、暂停/卸载、重载、重置状态控件 |
| **W2 · Authoring Guide & 行为断言 Recipes** | `server/recipes/`（新建：`guide.json` + 6 套带行为断言 Recipe）、`server/recipes.py`（新建）、`server/catalog.py`、`server/protocol.txt`、`tests/test_recipes.py`（新建） | 闲聊注入 0 字符；6 类意图准确命中；`lookup` 支持 `sandbox`/`guide:*`/`recipe:*`；全部 6 套 Recipe 通过「初态 → 操作 → 可观察结果/容差」可执行断言（含 `tool-workbench` 过期链断言） |
| **W3 · 分级 Verifier + 性质/不变量测试网 + SQL 窗口基准** | `server/verifier.py`（新建）、`server/verify_runtime.mjs`（新建）、`server/generation.py`（接入 Tier 0/1/2 + 1-shot 修复 + `context_for()` SQL 窗口下推）、`src/inspector.jsx`、`tests/test_verifier.py`（新建）、`tests/invariants.test.mjs`（新建）、`tests/test_invariants.py`（新建）、`tests/bench_forma.mjs`（新建） | Tier 0/1/2 输出完整 `coverage` 与 `sourceHashes`；混合回答双检；空宿主零副作用；`vm.Script` 仅编译不执行；缺 Node 诚实标 `skipped`；`context_for()` SQL 下推与旧实现等价且产出 24/10k 基准；INV-1~INV-6 全绿；既有测试全绿 |

> 注：`server/store.py`、`server/schema.json`、`server/sandbox_contract.py`、`src/sandbox-contract.js`、`src/runtime-core.js`、`src/host-actions.js`、`src/api.js`、`src/app.jsx`、`src/widgets.jsx` 的公共契约均已在 **Phase 3-0** 由主控一次性改毕并提交，Wave 1 三个分支完全不碰这些共享文件（零合并冲突）。
