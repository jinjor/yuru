import { Menu, type ContextMenuParams, type WebContents } from "electron";

// Electron は右クリックメニューを出さないので、画像の上でだけ「画像をコピー」を出す。
// copyImageAt はメインフレームの中で画像を探すので、preview iframe 内の画像は対象にしない。
export function showImageContextMenu(webContents: WebContents, params: ContextMenuParams): void {
  if (params.mediaType !== "image" || params.frame !== webContents.mainFrame) {
    return;
  }
  Menu.buildFromTemplate([
    { label: "Copy Image", click: () => webContents.copyImageAt(params.x, params.y) },
  ]).popup();
}
