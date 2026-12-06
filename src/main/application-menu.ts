import { APP_NAME } from "./app-title.js";
import { setApplicationMenu, type MenuItem } from "./infra/electron/menu.js";

// アプリのメニュー。開発中だけ、開発者ツールの切り替えを足す。
export function installApplicationMenu(isDev: boolean): void {
  const macAppExtras: MenuItem[] =
    process.platform === "darwin"
      ? [{ role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }]
      : [];
  setApplicationMenu([
    {
      label: APP_NAME,
      submenu: [
        { role: "about", label: `About ${APP_NAME}` },
        { type: "separator" },
        { label: "Settings...", enabled: false },
        { type: "separator" },
        ...macAppExtras,
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        ...(isDev
          ? ([{ type: "separator" }, { role: "toggleDevTools" }] satisfies MenuItem[])
          : []),
      ],
    },
  ]);
}
