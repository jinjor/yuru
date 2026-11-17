import {
  clipboard,
  Menu,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import fs from "fs";

export function showImageContextMenu(webContents: WebContents, params: ContextMenuParams): void {
  if (params.mediaType !== "image" || params.frame !== webContents.mainFrame) {
    return;
  }
  Menu.buildFromTemplate([
    { label: "Copy Image", click: () => webContents.copyImageAt(params.x, params.y) },
  ]).popup();
}

// 右ペインのファイル名の右クリック。相対パスと絶対パスのコピーと、OS のファイルマネージャーでの表示を出す。
// worktree 外のファイルには相対パスが無い (relativePath が null) ので、そのコピーを出さない。
// Changes の削除済みファイルのように実体がないパスは表示できないので、その項目を無効にする。
export function showFilePathContextMenu(absolutePath: string, relativePath: string | null): void {
  const copyRelativePath: MenuItemConstructorOptions[] =
    relativePath === null
      ? []
      : [{ label: "Copy Relative Path", click: () => clipboard.writeText(relativePath) }];
  Menu.buildFromTemplate([
    ...copyRelativePath,
    { label: "Copy Absolute Path", click: () => clipboard.writeText(absolutePath) },
    { type: "separator" },
    {
      label: revealInFileManagerLabel(),
      enabled: fs.existsSync(absolutePath),
      click: () => shell.showItemInFolder(absolutePath),
    },
  ]).popup();
}

// VS Code と同じく、OS ごとのファイルマネージャーの呼び名に合わせる。
function revealInFileManagerLabel(): string {
  switch (process.platform) {
    case "darwin":
      return "Reveal in Finder";
    case "win32":
      return "Reveal in File Explorer";
    default:
      return "Open Containing Folder";
  }
}
