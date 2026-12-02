# Forma Runtime SDK

在仓库根目录运行 `npm ci` 后，Node ESM 或浏览器打包器可直接导入 SDK。宿主负责绘制节点和保存状态。

```js
import { evaluateTree } from "./sdk/index.js";

const nodes = [{ id: "title", type: "text", props: { text: "你好" } }];
const view = evaluateTree({ nodes, state: {} });
console.log(view.roots);
```

`compileIR(nodes)` 编译节点，`evaluateTree` 求值，`encodeInstanceId` 为重复节点生成实例 ID。可通过 `parse` 和 `evaluate` 单独使用表达式求值器。控件触发时由 `executeAction` 计算状态变化，`resolveTurnSubmission` 组装提交内容，`runHostOps` 调用宿主注入的通知、发送、剪贴板和打开链接方法。
