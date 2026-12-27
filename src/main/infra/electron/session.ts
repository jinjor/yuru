import { session, type WebContents, type WebFrameMain } from "electron";

export interface WebRequest {
  url: string;
  initiatorOrigin: string | undefined;
  frameUrls: string[];
}

export interface FrameNavigation {
  isMainFrame: boolean;
  url: string;
  frameUrls: string[];
}

function listFrameUrls(frame: WebFrameMain | null | undefined): string[] {
  const urls: string[] = [];
  for (let current = frame; current; current = current.parent) {
    urls.push(current.url);
  }
  return urls;
}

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
