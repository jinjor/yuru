import os from "os";
import { pathToFileURL } from "url";
import { getDefaultBrowserPath, openUrl } from "../../infra/electron/open-url.js";
import { exec } from "../../infra/exec.js";

const externalUrlProtocols = new Set(["http:", "https:", "chrome:"]);

function isExternalUrlProtocol(protocol: string): boolean {
  return externalUrlProtocols.has(protocol);
}

async function openInChrome(url: URL): Promise<void> {
  try {
    await exec("open", ["-b", "com.google.Chrome", url.toString()], os.homedir());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to open Chrome. ${detail}`);
  }
}

async function openWithApp(appPath: string, target: string): Promise<void> {
  try {
    await exec("open", ["-a", appPath, target], os.homedir());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to open browser. ${detail}`);
  }
}

export class ExternalUrl {
  isExternalUrlProtocol(protocol: string): boolean {
    return isExternalUrlProtocol(protocol);
  }

  async openExternalUrl(url: string): Promise<void> {
    const parsedUrl = new URL(url);
    if (!isExternalUrlProtocol(parsedUrl.protocol)) {
      return;
    }
    if (parsedUrl.protocol === "chrome:") {
      await openInChrome(parsedUrl);
      return;
    }
    await openUrl(parsedUrl);
  }

  async openFileInBrowser(filePath: string): Promise<void> {
    if (process.platform === "darwin") {
      const browserPath = await getDefaultBrowserPath();
      if (browserPath) {
        await openWithApp(browserPath, filePath);
        return;
      }
    }
    await openUrl(pathToFileURL(filePath));
  }
}
