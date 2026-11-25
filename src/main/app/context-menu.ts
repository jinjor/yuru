import { Menu, type ContextMenuParams, type WebContents } from "electron";

export function showImageContextMenu(webContents: WebContents, params: ContextMenuParams): void {
  if (params.mediaType !== "image" || params.frame !== webContents.mainFrame) {
    return;
  }
  Menu.buildFromTemplate([
    { label: "Copy Image", click: () => webContents.copyImageAt(params.x, params.y) },
  ]).popup();
}
