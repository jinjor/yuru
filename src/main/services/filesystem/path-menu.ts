import fs from "fs";
import { copyText } from "../../infra/electron/clipboard.js";
import { revealInFileManager } from "../../infra/electron/file-manager.js";
import type { MenuItem } from "../../infra/electron/menu.js";

export function buildPathMenuItems(absolutePath: string, relativePath: string | null): MenuItem[] {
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
      label: getRevealInFileManagerLabel(),
      enabled: fs.existsSync(absolutePath),
      click: () => revealInFileManager(absolutePath),
    },
  ];
}

function getRevealInFileManagerLabel(): string {
  switch (process.platform) {
    case "darwin":
      return "Reveal in Finder";
    case "win32":
      return "Reveal in File Explorer";
    default:
      return "Open Containing Folder";
  }
}
