import { Menu, type MenuItemConstructorOptions } from "electron";

// Electron が中身を用意している標準の項目 (コピー・終了など)。
type MenuRole = NonNullable<MenuItemConstructorOptions["role"]>;

// メニューの 1 項目。区切り線、押せる項目、標準の項目、下に項目を持つ項目のどれか。
export type MenuItem =
  | { type: "separator" }
  | { label: string; enabled?: boolean; click?: () => void }
  | { role: MenuRole; label?: string }
  | { label: string; submenu: readonly MenuItem[] };

function toTemplate(items: readonly MenuItem[]): MenuItemConstructorOptions[] {
  return items.map((item) =>
    "submenu" in item ? { label: item.label, submenu: toTemplate(item.submenu) } : { ...item },
  );
}

// items をメニューにして、マウスの位置に出す。
export function popupMenu(items: readonly MenuItem[]): void {
  Menu.buildFromTemplate(toTemplate(items)).popup();
}

let applicationMenuSet = false;

// items を、アプリのメニュー (macOS なら画面の上端のメニュー) にする。アプリのメニューは 1 つ
// だけなので、前のメニューを黙って置き換えないように、2 回目は例外にする。
export function setApplicationMenu(items: readonly MenuItem[]): void {
  if (applicationMenuSet) {
    throw new Error("The application menu has already been set.");
  }
  applicationMenuSet = true;
  Menu.setApplicationMenu(Menu.buildFromTemplate(toTemplate(items)));
}
