// chrome:// はブラウザの内部ページだが、Chrome を指定すれば OS 経由で開ける。
const externalUrlProtocols = new Set(["http:", "https:", "chrome:"]);

export function isExternalUrlProtocol(protocol: string): boolean {
  return externalUrlProtocols.has(protocol);
}
