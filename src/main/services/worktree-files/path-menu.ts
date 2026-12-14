import fs from "fs";
import { copyText } from "../../infra/electron/clipboard.js";
import { revealInFileManager } from "../../infra/electron/file-manager.js";
import type { MenuItem } from "../../infra/electron/menu.js";

// 右ペインのファイル名の右クリックメニュー。相対パスと絶対パスのコピーと、OS のファイルマネージャーでの表示を出す。
// worktree 外のファイルには相対パスが無い (relativePath が null) ので、そのコピーを出さない。
// Changes の削除済みファイルのように実体がないパスは表示できないので、その項目を無効にする。
export function pathMenuItems(absolutePath: string, relativePath: string | null): MenuItem[] {
  const copyRelativePath: MenuItem[] =
    relativePath === null
      ? []
      : [{ kind: "action", label: "Copy Relative Path", click: () => copyText(relativePath) }];
  return [
    ...copyRelativePath,
    { kind: "action", label: "Copy Absolute Path", click: () => copyText(absolutePath) },
    { kind: "separator" },
    {
      kind: "action",
      label: revealInFileManagerLabel(),
      enabled: fs.existsSync(absolutePath),
      click: () => revealInFileManager(absolutePath),
    },
  ];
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
