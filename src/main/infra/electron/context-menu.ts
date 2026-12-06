import type { WebContents } from "electron";

// 右クリックされたところ。
export interface ContextMenuTarget {
  isImage: boolean;
  // 画面の本体か。iframe の中なら false。
  isMainFrame: boolean;
  // 右クリックされた位置の画像を、クリップボードにコピーする。画像は画面の本体の中だけを探す。
  copyImage: () => void;
}

// webContents の上で右クリックされたら listener を呼ぶ。Electron は自分ではメニューを出さない。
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
