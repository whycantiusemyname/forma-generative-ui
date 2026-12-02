# Forma DSL v2 底层改造契约与实施计划（P0 定稿）

> **状态**：已吸收 Astra High 独立架构评审的全部 6 条 Blocker 与 3 条 Should Fix，作为 P0 阶段多代理并行开发的**唯一契约依据**。
> **基线提交**：`main @ 8880e5a` → 开发分支 `feat/dsl-v2`。
> **可执行黄金夹具**：[`tests/fixtures/dsl-v2-golden.json`](../tests/fixtures/dsl-v2-golden.json)

---

## 1. P0 战略范围与减法边界

### 采用“有条件的路线 A”
保留 Forma 的父节点优先 NDJSON 流、SQLite WAL 存储、旧回答兼容和 150 个 React 组件渲染器；在 P0 先打通一条**精简、端到端可验证、包含真模型小样本对照**的 DSL v2 核心闭环，再决定 P1 是否继续扩展大集合函数库与 40+ 全量组件 Schema。

### P0 必须交付（In Scope）
1. **协议版本化 + 内存 IR 分离**：线上复用 `nodes[]` 零数据库迁移；内存编译严格区分协议版本（v1 / v2）、声明表（`state` / `computed`）、视觉模板树、事件模板与结构化诊断。
2. **阶段隔离的纯运行时（`src/expr.js` + `src/runtime-core.js`）**：明确区分**字面数据 / 渲染表达式 / 事件模板**，共享单次构树/单次动作总预算，Worker 退化为薄壳。
3. **稳定 ID 一维循环 + 条件渲染 + 有序派生**：支持 `state`、`computed`（有序数组）、`when`、`group`、`each`（1D 稳定唯一业务键 + 显式源数组按键写回），透明节点在进 React 前扁平展开。
4. **同步原子动作事务 + 宿主动作桥**：支持 `set`/`toggle`/`reset`/`push`/`remove`/`update(byId)`/`if` 与宿主动作 `copy`/`openUrl`/`send`/`toast`；修复原生 `<form>`（`layers.jsx`）、受控输入/中文 IME 回跳、Worker revision 竞态与 `api.js` 保存前发送漏洞。
5. **事务级 `PATCH /state` 校验 + 聚焦 P0 单源 Schema + 预算化上下文**：保持 `valid_activity_state` 对 v1 严格生效，v2 仅放行已声明可写键、拒绝写 `computed`。
6. **黄金夹具 + 真实浏览器/DOM 回归 + 模型小样本对照脚手架**：覆盖手写记录、真实生成接收路径（含逐点中断恢复）、历史回放，以及 **Forma NDJSON v2 vs `json-render`** 小样本评测脚本（配好 API Key 即刻可跑）。

### 明确留到 P1（Defer）
- 40+ 全量正式组件 Schema 与 110 长尾组件迁移（P0 仅覆盖本切片实际经过的约 18~25 个核心组件，长尾显式标为 `legacy` 只查公共字段）。
- 可写嵌套循环、任意深路径写回、`where` 复杂写回谓词、大集合函数库（`sortBy`/`map`/`sum` 等）。
- 异步工具生命周期（P2）、校验失败自动重试修复（P1）、第二个大型展示示例。

---

## 2. 向后兼容与安全红线

- **v1 零漂移**：不含 v2 特征的旧消息走 `version = 1`；所有 12 个内置示例、旧 SQLite 数据、`tests/test_activity_state.py`、`tests/turn-actions.test.mjs`、`tests/chart-bindings.test.mjs` 全部保持兼容且全绿。
- **用户输入永不二次插值**：`resolve()` 替换一次后绝不递归解析替换结果，用户输入 `节奏 {{minutes}}\n练习` 保持原样。
- **零任意代码执行**：严禁 `eval`、`new Function`、原型链访问（`__proto__`/`constructor`/`prototype`）、方法调用（`CallExpression` 仅允许白名单标识符函数）、非 `http(s):` URL。
- **构建产物纪律**：`tests/turn-actions.test.mjs` 直接读取 `public/assets/runtime.js`，集成前必须先 `npm run build` 再测；**各并行 worktree 不提交 `public/assets/*`**，由主控合并后统一构建。

---

## 3. DSL v2 精确契约

### 3.1 协议版本与线上记录规范

- **版本判定**：`nodes[]` 中出现 `type === "protocol"`（`props.version === 2`）、`type` 属于 `{"state","computed","each","group"}`、或任意节点包含 `when` / `props.on` 时，判定为 `protocolVersion = 2`；否则为 `1`。
- **线上记录保留字段**：`generation.py` 的 `accept()` 规范化后允许节点保留 `{ "id", "type", "parent", "props", "when"? }`（若模型把 `when` 写在 `props.when`，自动规范化提升到顶层 `node.when` 并从 `props` 移除）。
- **元节点硬规则（`protocol` / `state` / `computed`）**：
  1. 只能位于根级（`parent === "root"`），必须出现在首个视觉节点之前（否则拒绝并记录诊断）。
  2. **不登记进 `parents` 映射**，严禁任何视觉节点挂载到元节点下；不计入视觉节点数量（仅含元节点且无 `intro` 的回答按“没有可显示组件”报错）。
  3. **`state` 节点**：
     ```json
     {"id":"app_state","parent":"root","type":"state","props":{"values":{"threshold":60,"filter":"all","draftName":"","sensors":[...]}}}
     ```
     也兼容单变量简写 `{"name":"x","initial":0}`；禁止保留键（`__proto__`/`constructor`/`prototype`/`pi`/`PI`/`e`/`t`/`$value`/`$index`）。
  4. **`computed` 节点（有序列表，避免 JSON 键序歧义）**：
     ```json
     {"id":"app_computed","parent":"root","type":"computed","props":{"items":[
       {"name":"totalCount","expr":"{{len(sensors)}}"},
       {"name":"alertCount","expr":"{{count(sensors, s => s.temperature > threshold)}}"},
       {"name":"visibleSensors","expr":"{{filter(sensors, s => filter === 'all' ? true : (filter === 'alert' ? s.temperature > threshold : s.temperature <= threshold))}}"}
     ]}}
     ```
     按 `items` 数组顺序依次求值；禁止覆盖已声明的 `state` 键或重复声明同名 `computed`（冲突则记录诊断并跳过）；只读永不落库。

### 3.2 表达式阶段分离与安全预算（`src/expr.js`）

1. **三阶段严格分离**：
   - **渲染期求值字段**：普通展示/控件 `props`（`text`/`title`/`value`/`disabled`/`tone` 等）、顶层 `when`、`each.props.in`、`each.props.key`。
   - **事件期延迟模板（构树阶段绝不求值！）**：`props.on` 整棵子树原样保留在展开后的节点上，仅在事件触发时按最新状态求值。
   - **纯字面量字段**：用户状态字符串、`each.props.as` / `index` / `source`、`state.props.values` 初始数据。
2. **`jsep` 扩展规则（Node / Worker / 浏览器主线程一致初始化）**：
   - **移除正则改写 `Math.`**：改为 AST `MemberExpression` 识别 `Math.<fn>`（仅当 `object.type === "Identifier" && object.name === "Math"` 且作为合法白名单调用时解析，不破坏字符串字面量）。
   - **安全 `MemberExpression`**：支持 `obj.prop` 与 `arr[idx]`；对 `null`/`undefined` 安全返回 `undefined`；严禁访问原型链键；普通对象仅允许 `Object.hasOwn`；数组/字符串允许 `.length` 与合法下标；严禁通过成员表达式做函数调用（`a.b()` 直接拒绝）。
   - **支持 `ArrayExpression`** 与 **单表达式受限 `ArrowFunctionExpression`**（`s => expr` / `(s, i) => expr`，仅允许作为白名单集合函数参数，禁止块语句与赋值，形参允许遮蔽外层同名变量且不可泄漏）。
3. **P0 白名单函数**：
   - 保留全部 v1 函数（数学、颜色、`fixed`/`trim`/`wave`）。
   - 新增 P0 最小集合与工具函数：`len(x)`、`filter(arr, fn)`、`count(arr, fn?)`、`find(arr, fn)`、`some(arr, fn)`、`every(arr, fn)`、`includes(arrOrStr, v)`、`lower(s)`、`upper(s)`、`contains(s, q)`、`coalesce(a, b, ...)`、`number(x, fallback?)`、`string(x)`、`bool(x)`。
   - **仅事件期可用**：`uid(prefix?)`（渲染期调用报错并记诊断，确保渲染纯度）。
4. **共享总预算**：
   - 每次 `evaluateTree` 或 `executeAction` 创建唯一 `budget = { steps: 0, maxSteps: 20000, maxOutputChars: 64000 }` 并在所有表达式、派生值、循环和动作步骤间共享扣除；超限立即中止并记结构化诊断（动作产生**零补丁、零宿主副作用**）。

### 3.3 控制流、透明展开与稳定实例身份

1. **`when`**：求值为 falsy 时卸载该节点及全部后代。
2. **`group`**：透明分组容器；可挂 `when`，展开后将其子节点**直接扁平并入父节点 `children`**，进入 React 时不存在 `group` 包装 `<div>`。
3. **`each`**：
   ```json
   {"id":"sensor_loop","parent":"list_box","type":"each","props":{"in":"{{visibleSensors}}","as":"sensor","index":"i","key":"{{sensor.id}}","source":"sensors"}}
   ```
   - **正确展开顺序（修复 Blocker #4）**：
     1. 对 `props.in` 求值（非数组视为 `[]` 并记诊断；单循环上限 `100` 项）。
     2. 逐项先构造词法子作用域 `iterScope = { ...parentScope, [as]: item, [index || "$index"]: i }`。
     3. 在 `iterScope` 下求值 `props.key` 并转成非空字符串。
     4. **唯一性校验**：若 `key` 为空或与本循环前序项重复——若模板子树含可写/事件控件，跳过该重复实例并记录 `error` 诊断；若为纯只读展示循环，回退 `__idx_${i}` 并记录 `warning` 诊断。
     5. **无歧义实例 ID**：`instanceId = templateId + "::" + keyChain.map(k => encodeURIComponent(String(k))).join("/")`（因 `templateId` 仅含 `[A-Za-z0-9_-]`，`::` 永不碰撞）。
     6. 展开每个模板子节点并附带 `templateId` 与完整 `keyChain`（外层到内层）；**在遍历过程中扣减总节点上限 `600`**，达上限立即停止展开并记诊断。
     7. 展开结果直接扁平并入父节点 `children`，不产生多余 DOM 外壳。

### 3.4 纯运行时导出契约（`src/runtime-core.js`，B 与 C 的冻结接口）

- `compileIR(nodes)` → `{ version, stateDecls, writableKeys, computedDecls, computedKeys, templateById, childrenByParent, diagnostics }`
- `computeEnv(ir, state, extra)` → `{ defaults, values, computed, env, diagnostics }`
- `evaluateTree({ nodes, state, time, playing, revision, settled })` → `{ version, revision, settled, roots, defaults, computed, warnings, diagnostics }`
  - `roots` 中 `group`/`each` 已扁平展开；所有节点保留 `{ id, templateId, keyChain, type, props, children }`，且 `props.on` **未经渲染期求值**。
- `executeAction({ nodes, state, instanceId, templateId, keyChain, event, value, time })` →
  - 成功：`{ ok: true, patch, nextState, hostOps, diagnostics }`
  - 失败（实例已删/分支隐藏/键重复/超预算/写只读 `computed` 或未声明 v2 键/求值报错）：`{ ok: false, patch: null, hostOps: [], error, diagnostics }`（**严格零副作用**）
  - **动作原语（P0 封闭集合）**：
    - 状态：`set(target, value)`、`toggle(target)`、`reset(targets?)`、`push(target, item, prepend?)`、`remove(target, byId)`、`update(target, byId, patch)`
    - 控制：`if(test, then, else?)`（最大嵌套深度 6，单事务总步数上限 64）
    - 宿主：`copy(text, notice?)`、`openUrl(url)`、`toast(text)`、`send(message)`（`send` 至多一次且为终止动作）
  - **重定位语义**：触发时从最新 `state` 重新计算 `computed` 并验证祖先 `when` 与 `each` 中的 `keyChain` 仍存在且唯一，然后实时重建词法作用域（绝不读取旧渲染帧冻结的对象快照！）。
- `resolveTurnSubmission({ nodes, state, sourceId, submitterId, keyChain, time })` → `{ text }` | `{ error }`
  - 统一处理 v1 与 v2（含 `each` 内部 `<form>`），校验表单、submitter、祖先可见性与最新状态。

### 3.5 浏览器同步输入、版本采纳、原生表单与保存确认

- **`RenderedUI`（`src/widgets.jsx`）**：
  - 维护 `liveStateRef` 与单调递增 `revision`；仅当 `e.data.revision >= lastAppliedRevision` 且不回滚更新中的受控状态时采纳 Worker 结果。
  - `input`/`textarea`/`slider`/`number`/`checkbox`/`toggle`/`select`/`segments` 支持受控 `value` + `on.change`（与 v1 `bind` 共存）；文本输入兼容中文输入法 `compositionstart`/`compositionend`，避免异步树回跳打断组字。
  - `reset` 明确范围：v2 全局重置写回所有 `stateDecls` 默认值；卡片/局部重置只重置目标声明键。
- **原生 `<form>`（`src/layers.jsx`）**：
  - 保留唯一 `onSubmit` 入口，支持 v1 `action: "send"` 与 v2 `on.submit`（传递 `n.id`/`n.templateId`/`n.keyChain`/`submitterId`）；若按钮为 `submit: true`，禁止同时触发 `on.click` 造成双发或绕过原生校验。
- **`src/api.js` + `src/app.jsx` 保存前发送契约**：
  - `api()` 抛出带 `err.status` 的错误。
  - `saveState()` 区分 **4xx 不可重试校验错误**（立刻清除该无效补丁并派发 `forma-state-rejected`，不死循环重试）与 **网络/5xx 可重试错误**。
  - `flushState(id)` 返回 `{ ok, error? }`；`app.jsx` 发送新回合前检查确认状态落库成功，失败则提示用户而不带着旧服务端状态发新回合。

### 3.6 服务端校验、预览、上下文与事务级 `PATCH`

- **单源聚焦 Schema（`server/schema.json` + `server/catalog.py`）**：
  - P0 覆盖本切片实际使用的 ~25 个组件与元/控制节点（标注 `props` 的 `phase: literal | render | event`、类型、必填、枚举与允许子节点），长尾 120+ 组件沿用现目录并标为 `legacy`。
  - `catalog.py` 从 `schema.json` 生成核心与按需提示；将 `state`/`computed`/`each`/`group`/`when`/`on` 归入 `dynamic` 族，并在 `ROUTES` 中为动态列表/筛选/监控/CRUD/表单任务自动路由，保持普通问答短提示。
- **流式预览（`server/preview.py` + `server/generation.py`）**：
  - 仅无 `when`、无 `on` 且不在 `each` 祖先下的静态白名单文本/表格行才允许早显预览；其余等待记录完整。
  - 任何截断恢复严格等于已提交记录前缀。
- **预算化多轮上下文（`server/generation.py` `context_for`）**：
  - v2 回答超预算时保留模板 `id`/`parent`/`type`/`when`/`each` 与 `state` 键/类型/数组计数及最多 3 条样本、`computed` 名称与 `on` 动作目标，并显式标注 `truncated: true`。
- **事务级 `PATCH /api/messages/:id/state`（`serve.py` + `server/store.py`）**：
  - 保留 `valid_activity_state()` 供 v1 倒计时/可编辑清单及既有单测使用。
  - 在 `store.change_state()` 的 SQLite `BEGIN IMMEDIATE` 事务内读出消息 `nodes`，按协议版本与键归属校验：
    - v1：严格沿用原规则（倒计时/清单走 `valid_activity_state`）；
    - v2：仅允许写入已声明 `state` 键或节点 `bind` 键，**拒绝写入 `computed` 或未声明键**；应用受限 JSON 校验（深度 ≤ 6、列表 ≤ 200、对象键 ≤ 64、无原型污染键、有限数、字符串 ≤ 4000、合并后总 UTF-8 字节 ≤ 128KB），校验失败整笔回滚数据库原值不变。
  - `payload(max_bytes=...)` 按路由配置：`PATCH /state` 允许 `128000` 字节，其余接口保持 `64000`。

---

## 4. P0 四路 `worktree` 并行分工（无文件冲突边界）

| 分工 | 独占文件范围 | 合并验收门槛 |
| :--- | :--- | :--- |
| **A. 服务端协议与存储** | `server/schema.json`（新建）、`server/catalog.py`、`server/generation.py`、`server/preview.py`、`server/reading.py`、`server/store.py`、`server/protocol.txt`、`serve.py`、`tests/test_dsl_v2_server.py`（新建） | 黄金夹具走真实 `generation.generate` 接收路径；任一截断点仅恢复已提交前缀；v1/v2 非法 `PATCH` 实测 DB 原值不变；全部既有 Python `unittest` 全绿 |
| **B. 纯运行时** | `src/expr.js`（新建）、`src/runtime-core.js`、`src/runtime.worker.js`、`tests/runtime-v2.test.mjs`（新建） | Node / 主线程 / Worker 求值完全一致；通过黄金夹具全部渲染、展开、派生、原子事务、过期实例拒绝与预算超限零副作用用例；不提交 `public/assets/*` |
| **C. 浏览器与宿主** | `src/host-actions.js`（新建）、`src/widgets.jsx`、`src/layers.jsx`、`src/api.js`、`src/app.jsx`、`src/inspector.jsx`、`tests/browser-host-v2.test.mjs`（新建） | 受控输入/中文 IME 不回跳、revision 采纳、透明节点无多壳、`layers.jsx` 表单单入口、400 不死循环、保存失败阻断发送、宿主动作与 Inspector 诊断均通过测试；不提交 `public/assets/*` |
| **D. 独立验收与模型对照** | `server/examples.py`（新增纯 DSL v2 示例 `sensors`）、`tests/test_dsl_v2_e2e.py`（新建）、`tests/eval_dsl_bakeoff.py`（新建） | 黑盒验收覆盖“手写夹具 / 真实接收流 / 历史回放”；提供可离线的 `Forma NDJSON v2 vs json-render` 四题对照评测脚本（配置 API Key 后可直接跑真模型打分） |

**主控集成步骤**：合并 A + B + C + D → `npm run build`（单一负责人产出 `public/assets/*`）→ 全量跑 `python -m unittest discover -s tests` + `node --test tests/*.test.mjs` → 启动 `python serve.py --port 8766 --data-dir .data/check` 做真实浏览器端到端核验。
