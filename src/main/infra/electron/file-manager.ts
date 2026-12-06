import { shell } from "electron";

// OS のファイルマネージャー (Finder など) で、そのファイルを選んだ状態のフォルダを開く。
export function revealInFileManager(absolutePath: string): void {
  shell.showItemInFolder(absolutePath);
}
