import { protocol, session } from "electron";
import { toAppError } from "../errors/app-error.js";
import { recordAppError } from "../errors/center.js";
import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_SCHEME,
  PDF_PREVIEW_SCHEME,
  PDF_VIEWER_ORIGIN,
  type HtmlPreviewGrants,
  type PdfPreviewGrants,
} from "../features/preview/index.js";

export function isHtmlPreviewUrl(url: string): boolean {
  try {
    return new URL(url).protocol === `${HTML_PREVIEW_SCHEME}:`;
  } catch {
    return false;
  }
}

export function isPdfFrame(frame: Electron.WebFrameMain | null | undefined): boolean {
  for (let current = frame; current; current = current.parent) {
    if (
      current.url.startsWith(`${PDF_PREVIEW_SCHEME}:`) ||
      current.url.startsWith(`${PDF_VIEWER_ORIGIN}/`)
    ) {
      return true;
    }
  }
  return false;
}

// HTML と PDF のプレビューを、許可した分だけ専用の protocol で配信する。
export function registerPreviewProtocols(
  htmlPreviewGrants: HtmlPreviewGrants,
  pdfPreviewGrants: PdfPreviewGrants,
): void {
  protocol.handle(PDF_PREVIEW_SCHEME, (request) =>
    pdfPreviewGrants.respond(request.url, request.method),
  );
  protocol.handle(HTML_PREVIEW_SCHEME, async (request) => {
    try {
      const response = await htmlPreviewGrants.respond(request.url, request.method);
      return new Response(new Uint8Array(response.body), {
        headers: response.headers,
        status: response.status,
      });
    } catch (error) {
      recordAppError(toAppError(error));
      return new Response("HTML preview failed", {
        headers: {
          "Content-Security-Policy": HTML_PREVIEW_CSP,
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        },
        status: 500,
      });
    }
  });
}

export function configureBrowserRequests(pdfPreviewGrants: PdfPreviewGrants): void {
  // 同じ Session の onBeforeRequest は最後のリスナーだけが有効になる。
  // 登録はここに集約し、通信ルールは shouldCancelRequest でまとめて判定する。
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: shouldCancelRequest(details, pdfPreviewGrants) });
  });
}

function shouldCancelRequest(
  details: Electron.OnBeforeRequestListenerDetails,
  pdfPreviewGrants: PdfPreviewGrants,
): boolean {
  const fromPdf =
    isPdfFrame(details.frame) ||
    details.initiatorOrigin?.startsWith(`${PDF_PREVIEW_SCHEME}:`) ||
    details.initiatorOrigin === PDF_VIEWER_ORIGIN;
  if (fromPdf) {
    // 内蔵ビューアのリソースと有効な PDF 以外は読ませない。HTTP / file / 別 preview も拒否する。
    const allowed =
      pdfPreviewGrants.isActive(details.url) ||
      details.url.startsWith(`${PDF_VIEWER_ORIGIN}/`) ||
      details.url.startsWith("chrome://resources/");
    return !allowed;
  }
  return false;
}

export function configureBrowserPermissions(): void {
  // Yuru 本体は browser permission API を使わない。preview の HTML が権限を要求しても
  // prompt を出したり暗黙に許可したりしない。
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
}
