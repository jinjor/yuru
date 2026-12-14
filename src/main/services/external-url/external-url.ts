import os from "os";
import { openUrl } from "../../infra/electron/open-url.js";
import { exec } from "../../infra/exec.js";

// chrome:// はブラウザの内部ページだが、Chrome を指定すれば OS 経由で開ける。
const externalUrlProtocols = new Set(["http:", "https:", "chrome:"]);

function isExternalUrlProtocol(protocol: string): boolean {
  return externalUrlProtocols.has(protocol);
}

// chrome:// には OS の既定のアプリがいないので、バンドル ID で Chrome を指定して開く。
async function openInChrome(url: URL): Promise<void> {
  try {
    await exec("open", ["-b", "com.google.Chrome", url.toString()], os.homedir());
  } catch (error) {
    // 失敗理由 (Chrome 未インストールなど) は環境に依るので、事実だけの文に
    // 内部メッセージを添えて出す。
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to open Chrome. ${detail}`);
  }
}

// URL を Yuru の外のアプリで開く。
export class ExternalUrl {
  isExternalUrlProtocol(protocol: string): boolean {
    return isExternalUrlProtocol(protocol);
  }

  // 外部で開いてよいスキームか、ここで判断する。Markdown の mailto: のように対応しないリンクは開かない。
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
}
