export async function runHostOps(hostOps, { notice, sendMessage, clipboard, openWindow }) {
  for (const op of hostOps) {
    switch (op.op) {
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
