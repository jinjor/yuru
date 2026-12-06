import { shell } from "electron";

// URL を OS の既定のアプリで開く。
export async function openUrl(url: URL): Promise<void> {
  await shell.openExternal(url.toString());
}
