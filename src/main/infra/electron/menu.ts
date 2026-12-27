import { Menu, type MenuItemConstructorOptions } from "electron";

// Electron が中身を用意している標準の項目 (コピー・終了など)。
type MenuRole = NonNullable<MenuItemConstructorOptions["role"]>;

// メニューの 1 項目。区切り線、押せる項目、標準の項目、下に項目を持つ項目のどれか。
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

// items をメニューにして、マウスの位置に出す。
export function popupMenu(items: readonly MenuItem[]): void {
  Menu.buildFromTemplate(buildMenuTemplate(items)).popup();
}

let applicationMenuSet = false;

// items を、アプリのメニュー (macOS なら画面の上端のメニュー) にする。アプリのメニューは 1 つ
// だけなので、前のメニューを黙って置き換えないように、2 回目は例外にする。
export function setApplicationMenu(items: readonly MenuItem[]): void {
  if (applicationMenuSet) {
    throw new Error("The application menu has already been set.");
  }
  applicationMenuSet = true;
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(items)));
}
