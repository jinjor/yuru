import { Menu, type MenuItemConstructorOptions } from "electron";

type MenuRole = NonNullable<MenuItemConstructorOptions["role"]>;

export type MenuItem =
  | { kind: "separator" }
  | { kind: "action"; label: string; enabled?: boolean; click?: () => void }
  | { kind: "role"; role: MenuRole; label?: string }
  | { kind: "submenu"; label: string; submenu: readonly MenuItem[] };

function buildMenuTemplate(items: readonly MenuItem[]): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    switch (item.kind) {
      case "separator":
        return { type: "separator" };
      case "action":
      case "role": {
        const { kind: _kind, ...options } = item;
        return options;
      }
      case "submenu":
        return { label: item.label, submenu: buildMenuTemplate(item.submenu) };
    }
  });
}

// items をメニューにして、マウスの位置に出す。返す Promise は、メニューが閉じたら解決する。
// 項目を選んで閉じたときは、その click が先に呼ばれる。
export function popupMenu(items: readonly MenuItem[]): Promise<void> {
  return new Promise((resolve) => {
    Menu.buildFromTemplate(buildMenuTemplate(items)).popup({ callback: resolve });
  });
}

let applicationMenuSet = false;

export function setApplicationMenu(items: readonly MenuItem[]): void {
  if (applicationMenuSet) {
    throw new Error("The application menu has already been set.");
  }
  applicationMenuSet = true;
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(items)));
}
