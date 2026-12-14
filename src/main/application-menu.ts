import { APP_NAME } from "./app-title.js";
import { setApplicationMenu, type MenuItem } from "./infra/electron/menu.js";

// アプリのメニュー。開発中だけ、開発者ツールの切り替えを足す。
export function installApplicationMenu(isDev: boolean): void {
  const macAppExtras: MenuItem[] =
    process.platform === "darwin"
      ? [
          { kind: "role", role: "hide" },
          { kind: "role", role: "hideOthers" },
          { kind: "role", role: "unhide" },
          { kind: "separator" },
        ]
      : [];
  setApplicationMenu([
    {
      kind: "submenu",
      label: APP_NAME,
      submenu: [
        { kind: "role", role: "about", label: `About ${APP_NAME}` },
        { kind: "separator" },
        { kind: "action", label: "Settings...", enabled: false },
        { kind: "separator" },
        ...macAppExtras,
        { kind: "role", role: "quit" },
      ],
    },
    {
      kind: "submenu",
      label: "Edit",
      submenu: [
        { kind: "role", role: "undo" },
        { kind: "role", role: "redo" },
        { kind: "separator" },
        { kind: "role", role: "cut" },
        { kind: "role", role: "copy" },
        { kind: "role", role: "paste" },
        { kind: "role", role: "selectAll" },
      ],
    },
    {
      kind: "submenu",
      label: "View",
      submenu: [
        { kind: "role", role: "resetZoom" },
        { kind: "role", role: "zoomIn" },
        { kind: "role", role: "zoomOut" },
        ...(isDev
          ? ([{ kind: "separator" }, { kind: "role", role: "toggleDevTools" }] satisfies MenuItem[])
          : []),
      ],
    },
  ]);
}
