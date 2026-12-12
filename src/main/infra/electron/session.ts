import { session, type WebContents, type WebFrameMain } from "electron";

// 画面の中から出たリクエスト 1 件。
export interface WebRequest {
  url: string;
  // リクエストを出したページの origin。分からなければ undefined。
  initiatorOrigin: string | undefined;
  // リクエストを出したフレームと、その親のフレームの URL。近い順。
  frameUrls: string[];
}

// フレーム遷移 1 件。
export interface FrameNavigation {
  isMainFrame: boolean;
  url: string;
  // 遷移しようとしているフレームと、その親のフレームの URL。近い順。
  frameUrls: string[];
}

// frame と、その親のフレームの URL。近い順。
function listFrameUrls(frame: WebFrameMain | null | undefined): string[] {
  const urls: string[] = [];
  for (let current = frame; current; current = current.parent) {
    urls.push(current.url);
  }
  return urls;
}

// フレーム遷移を、shouldPrevent が true を返したら止める。
export function onFrameNavigate(
  webContents: WebContents,
  shouldPrevent: (navigation: FrameNavigation) => boolean,
): void {
  webContents.on("will-frame-navigate", (event) => {
    if (
      shouldPrevent({
        isMainFrame: event.isMainFrame,
        url: event.url,
        frameUrls: listFrameUrls(event.frame),
      })
    ) {
      event.preventDefault();
    }
  });
}

let requestsFiltered = false;
let permissionsHandled = false;

// 画面の中から出るリクエストを、shouldCancel が true を返したら止める。Electron はこの判定を
// 1 つしか持てず、後から登録したものだけが効く。前の判定を黙って消さないように、2 回目は例外にする。
export function filterRequests(shouldCancel: (request: WebRequest) => boolean): void {
  if (requestsFiltered) {
    throw new Error("Requests are already filtered.");
  }
  requestsFiltered = true;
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

// ページがブラウザの権限 (カメラ・通知など) を求めても、確認を出さずに断る。Electron は権限の
// 判定を 1 つしか持てず、後から登録したものだけが効く。前の判定を黙って消さないように、2 回目は例外にする。
export function denyBrowserPermissions(): void {
  if (permissionsHandled) {
    throw new Error("Browser permissions are already handled.");
  }
  permissionsHandled = true;
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
}
