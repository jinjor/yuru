import type { ContextMenuTarget } from "./infra/electron/context-menu.js";
import { popupMenu } from "./infra/electron/menu.js";

// 画面の本体の画像の上でだけ「画像をコピー」を出す。preview の iframe の中の画像は、
// 画面の本体の中を探すコピーでは取れないので出さない。
export function showContextMenu(target: ContextMenuTarget): void {
  if (!target.isImage || !target.isMainFrame) {
    return;
  }
  popupMenu([{ kind: "action", label: "Copy Image", click: target.copyImage }]);
}
