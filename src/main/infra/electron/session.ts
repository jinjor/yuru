import { session, type WebFrameMain } from "electron";

// 画面の中から出たリクエスト 1 件。
export interface WebRequest {
  url: string;
  // リクエストを出したページの origin。分からなければ undefined。
  initiatorOrigin: string | undefined;
  // リクエストを出したフレームと、その親のフレームの URL。近い順。
  frameUrls: string[];
}

// frame と、その親のフレームの URL。近い順。
export function listFrameUrls(frame: WebFrameMain | null | undefined): string[] {
  const urls: string[] = [];
  for (let current = frame; current; current = current.parent) {
    urls.push(current.url);
  }
  return urls;
}

// 画面の中から出るリクエストを、shouldCancel が true を返したら止める。Electron はこの判定を
// 1 つしか持てず、後から登録したものだけが効くので、呼ぶのは 1 回だけにする。
export function filterRequests(shouldCancel: (request: WebRequest) => boolean): void {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel: shouldCancel({
        url: details.url,
        initiatorOrigin: details.initiatorOrigin,
        frameUrls: listFrameUrls(details.frame),
      }),
    });
  });
}

// ページがブラウザの権限 (カメラ・通知など) を求めても、確認を出さずに断る。
export function denyBrowserPermissions(): void {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
}
