import type { ContextMenuTarget } from "./infra/electron/context-menu.js";
import { popupMenu } from "./infra/electron/menu.js";

export function showContextMenu(target: ContextMenuTarget): void {
  if (!target.isImage || !target.isMainFrame) {
    return;
  }
  void popupMenu([{ kind: "action", label: "Copy Image", click: target.copyImage }]);
}
