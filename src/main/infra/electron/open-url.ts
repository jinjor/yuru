import { shell } from "electron";

export async function openUrl(url: URL): Promise<void> {
  await shell.openExternal(url.toString());
}
