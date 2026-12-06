import { shell } from "electron";
import os from "os";
import { exec } from "../exec.js";

// URL を OS の既定のアプリで開く。chrome:// には OS の既定ハンドラがいないので、バンドル ID で
// Chrome を指定して開く。
export async function openUrl(url: URL): Promise<void> {
  if (url.protocol === "chrome:") {
    try {
      await exec("open", ["-b", "com.google.Chrome", url.toString()], os.homedir());
    } catch (error) {
      // 失敗理由 (Chrome 未インストールなど) は環境に依るので、事実だけの文に
      // 内部メッセージを添えて出す。
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to open Chrome. ${detail}`);
    }
    return;
  }
  await shell.openExternal(url.toString());
}
