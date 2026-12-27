import { shell } from "electron";

export function revealInFileManager(absolutePath: string): void {
  shell.showItemInFolder(absolutePath);
}
