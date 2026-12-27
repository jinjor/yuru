import type { WebContents } from "electron";

export interface ContextMenuTarget {
  isImage: boolean;
  isMainFrame: boolean;
  copyImage: () => void;
}

export function onContextMenu(
  webContents: WebContents,
  listener: (target: ContextMenuTarget) => void,
): void {
  webContents.on("context-menu", (_event, params) => {
    listener({
      isImage: params.mediaType === "image",
      isMainFrame: params.frame === webContents.mainFrame,
      copyImage: () => webContents.copyImageAt(params.x, params.y),
    });
  });
}
