import { openUrl } from "../../infra/electron/open-url.js";

// chrome:// はブラウザの内部ページだが、Chrome を指定すれば OS 経由で開ける。
const externalUrlProtocols = new Set(["http:", "https:", "chrome:"]);

function isExternalUrlProtocol(protocol: string): boolean {
  return externalUrlProtocols.has(protocol);
}

// URL を Yuru の外のアプリで開く。
export class ExternalUrl {
  isExternalUrlProtocol(protocol: string): boolean {
    return isExternalUrlProtocol(protocol);
  }

  // 外部で開いてよいスキームか、ここで判断する。Markdown の mailto: のように対応しないリンクは開かない。
  async open(url: string): Promise<void> {
    const parsedUrl = new URL(url);
    if (!isExternalUrlProtocol(parsedUrl.protocol)) {
      return;
    }
    await openUrl(parsedUrl);
  }
}
