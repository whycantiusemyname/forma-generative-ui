import { assertProtocolJson } from "./runtime-core.js";

// A superseded invoke can resolve to the *new* slot state. Track its owner
// independently so a late caller cannot write to its original targets.
const activeRequests = new WeakMap();

async function callTool(op, broker, commitState, notice, isStale) {
  if (isStale?.()) return { status: "superseded" };
  if (!broker) {
    notice("当前环境未启用宿主工具。");
    return { status: "error" };
  }
  let requests = activeRequests.get(broker);
  if (!requests) activeRequests.set(broker, requests = new Map());
  const token = Symbol();
  requests.set(op.slotId, token);
  function publish(status, fields = {}) {
    const patch = {};
    for (const [field, value] of Object.entries({ statusTarget: status, ...fields })) {
      if (op[field]) {
        assertProtocolJson(value);
        patch[op[field]] = value;
      }
    }
    if (Object.keys(patch).length) commitState?.(patch);
  }
  try {
    publish("loading", { errorTarget: "" });
    const result = await broker.invoke(op.slotId, {
      tool: op.tool, args: op.args, confirmed: !!op.confirmed,
    });
    const slot = broker.getState(op.slotId);
    if (isStale?.() || requests.get(op.slotId) !== token || slot !== result) {
      return { status: "superseded" };
    }
    if (slot.status === "success") {
      publish("success", { resultTarget: slot.data, errorTarget: "" });
    } else if (slot.status === "confirmation_required") {
      publish(slot.status);
      notice(slot.summary || "该工具需要明确确认后才能执行。");
    } else if (slot.status === "error") {
      publish("error", { errorTarget: slot.error || "工具调用失败" });
      notice("工具执行失败：" + (slot.error || "未知错误"));
    }
    return { status: slot.status };
  } catch (error) {
    if (isStale?.() || requests.get(op.slotId) !== token) {
      return { status: "superseded" };
    }
    const message = String(error.message || "工具调用失败").slice(0, 4000);
    publish("error", { errorTarget: message });
    notice("工具执行失败：" + message);
    return { status: "error" };
  } finally {
    if (requests.get(op.slotId) === token) requests.delete(op.slotId);
  }
}

export async function runHostOps(hostOps, { notice, sendMessage, clipboard, openWindow, toolBroker, commitState, isStale }) {
  for (const op of hostOps) {
    if (isStale?.()) return { aborted: true, reason: "stale" };
    switch (op.op) {
      case "callTool": {
        const outcome = await callTool(op, toolBroker, commitState, notice, isStale);
        if (outcome?.status === "superseded" || isStale?.()) {
          return { aborted: true, reason: "superseded" };
        }
        break;
      }
      case "openEntityDetail": {
        const entity = toolBroker?.getEntity(op.refId);
        if (!entity) notice("未找到实体引用：" + op.refId);
        else notice([entity.title || entity.name || entity.type,
          entity.snippet || entity.address || entity.excerpt || (entity.record && JSON.stringify(entity.record)),
          entity.url].filter(Boolean).join("\n"));
        break;
      }
      case "copy":
        try {
          await clipboard.writeText(op.text);
          notice(op.notice || "已复制");
        } catch {
          notice("复制失败，请检查剪贴板权限。");
        }
        break;
      case "openUrl":
        try {
          if (typeof op.url !== "string" || !/^https?:\/\/[^/\\\s]/i.test(op.url) ||
              /[\s\\]/.test(op.url)) throw Error();
          new URL(op.url);
        } catch {
          notice("链接无效，仅支持 HTTP 或 HTTPS 地址。");
          break;
        }
        try {
          if (!openWindow(op.url, "_blank", "noopener,noreferrer"))
            notice("若链接未打开，请检查浏览器弹窗设置。");
        } catch {
          notice("打开链接失败，请检查浏览器弹窗设置。");
        }
        break;
      case "toast":
        notice(op.text);
        break;
      case "send":
        await sendMessage(op.message);
        return;
    }
  }
}
