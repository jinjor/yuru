import { Menu } from "electron";

// メニューの 1 項目。区切り線か、押せる項目。
export type MenuItem =
  | { type: "separator" }
  | { label: string; enabled?: boolean; click: () => void };

// items をメニューにして、マウスの位置に出す。
export function popupMenu(items: readonly MenuItem[]): void {
  Menu.buildFromTemplate([...items]).popup();
}
