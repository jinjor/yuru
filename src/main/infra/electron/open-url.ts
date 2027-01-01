import { app, shell } from "electron";

export async function openUrl(url: URL): Promise<void> {
  await shell.openExternal(url.toString());
}

export async function getDefaultBrowserPath(): Promise<string | null> {
  try {
    const info = await app.getApplicationInfoForProtocol("https://");
    return info.path || null;
  } catch {
    return null;
  }
}
