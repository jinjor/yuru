import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import type { HtmlPreviewGrant } from "../../../shared/preview.js";
import { isBinaryContent } from "../../infra/binary-content.js";
import { isErrnoException } from "../../infra/errno.js";
import { readRegularFile, statExisting } from "../../infra/fs.js";
import { isPathWithin } from "../../infra/path.js";

export const HTML_PREVIEW_SCHEME = "yuru-preview-html";

// HTML は sandbox iframe で開くが、レスポンス側でも同じ制約を課す。ローカルの
// CSS / JavaScript とインラインの CSS / JavaScript だけを許可し、通信や埋め込みは許可しない。
// allow-same-origin は、preview に origin を与えて localStorage 等を例外にせず使わせるため。
// grant ごとに host が変わるので preview 同士も別 origin で、Yuru 本体とも別 origin のまま。
export const HTML_PREVIEW_CSP = [
  "sandbox allow-scripts allow-same-origin",
  "default-src 'none'",
  `script-src ${HTML_PREVIEW_SCHEME}: 'unsafe-inline'`,
  `style-src ${HTML_PREVIEW_SCHEME}: 'unsafe-inline'`,
  `img-src ${HTML_PREVIEW_SCHEME}: data:`,
  `font-src ${HTML_PREVIEW_SCHEME}: data:`,
  `media-src ${HTML_PREVIEW_SCHEME}: data:`,
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

interface StoredHtmlPreviewGrant {
  entryContent: Buffer;
  entryPath: string;
  root: string;
}

interface ChannelHtmlPreviewGrant extends StoredHtmlPreviewGrant {
  id: string;
  url: string;
}

interface HtmlPreviewResponse {
  body: Buffer;
  headers: Record<string, string>;
  status: number;
}

const contentTypes = new Map<string, string>([
  [".avif", "image/avif"],
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".htm", "text/html; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".ogg", "audio/ogg"],
  [".otf", "font/otf"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ttf", "font/ttf"],
  [".txt", "text/plain; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".wav", "audio/wav"],
  [".webm", "video/webm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

function getContentType(filePath: string): string {
  return contentTypes.get(path.extname(filePath).toLowerCase()) ?? "application/octet-stream";
}

function errorResponse(status: number, message: string): HtmlPreviewResponse {
  return {
    body: Buffer.from(message),
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": HTML_PREVIEW_CSP,
      "X-Content-Type-Options": "nosniff",
    },
    status,
  };
}

function decodeRequestPath(pathname: string): string | null {
  try {
    return pathname
      .split("/")
      .slice(1)
      .map((segment) => decodeURIComponent(segment))
      .join("/");
  } catch {
    return null;
  }
}

function resolveRelativePath(
  root: string,
  requestedPath: string,
): {
  absolutePath: string;
  relativePath: string;
} | null {
  if (requestedPath.includes("\0")) {
    return null;
  }
  const absolutePath = path.resolve(root, requestedPath);
  if (!isPathWithin(root, absolutePath) || absolutePath === root) {
    return null;
  }
  return {
    absolutePath,
    relativePath: path.relative(root, absolutePath).split(path.sep).join("/"),
  };
}

function encodeUrlPath(relativePath: string): string {
  return relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

// HTML プレビュー対象の解決。worktree 内なら root=worktree ルート、外なら root=entry の
// 親ディレクトリ (相対参照される CSS / JavaScript は大抵同じディレクトリにある)。
export async function resolveHtmlPreviewEntry(
  workingRoot: string,
  filePath: string,
): Promise<{ root: string; path: string } | null> {
  const basePath = path.resolve(workingRoot);
  const absolutePath = path.resolve(basePath, filePath);
  const stats = await statExisting(absolutePath);
  if (!stats?.isFile()) {
    return null;
  }
  if (isPathWithin(basePath, absolutePath) && absolutePath !== basePath) {
    return {
      root: workingRoot,
      path: path.relative(basePath, absolutePath).split(path.sep).join("/"),
    };
  }
  return { root: path.dirname(absolutePath), path: path.basename(absolutePath) };
}

// worktree 外の HTML ファイルをテキストとして読む。不在・バイナリなら null。
export async function readExternalHtmlContent(absolutePath: string): Promise<string | null> {
  const buffer = await readRegularFile(absolutePath);
  if (buffer === null || isBinaryContent(buffer)) {
    return null;
  }
  return buffer.toString("utf-8");
}

// 取得済みの worktree バッファを HTML テキストへ変換する。不在・バイナリなら null。
export function decodeHtmlContent(buffer: Buffer | null): string | null {
  if (buffer === null || isBinaryContent(buffer)) {
    return null;
  }
  return buffer.toString("utf-8");
}

/**
 * HTML preview URL の host を、読み取りを許可する root ディレクトリへ対応付ける。
 * URL に実パスは含めない。preview が読めるのは root の内側だけで、channel を閉じると
 * 同じ URL からは何も読めなくなる。
 */
export class HtmlPreviewGrants {
  private readonly grants = new Map<string, StoredHtmlPreviewGrant>();
  private readonly channelGrants = new Map<string, ChannelHtmlPreviewGrant>();
  private readonly activeChannels = new Map<string, number>();
  private nextToken = 1;

  openChannel(channelKey: string): void {
    this.activeChannels.set(channelKey, this.nextToken++);
  }

  closeChannel(channelKey: string): void {
    this.activeChannels.delete(channelKey);
    this.deleteChannelGrant(channelKey);
  }

  // 1 回の読み込みの世代を確定する。最初の await より前に呼び、完了後の差し替えや
  // 消去で照合することで、開き直しや追い越しで古い読み込みが有効 URL を壊すのを防ぐ。
  beginLoad(channelKey: string): number | null {
    if (!this.activeChannels.has(channelKey)) {
      return null;
    }
    const token = this.nextToken++;
    this.activeChannels.set(channelKey, token);
    return token;
  }

  clearChannelGrant(channelKey: string, token: number): void {
    if (this.activeChannels.get(channelKey) !== token) {
      return;
    }
    this.deleteChannelGrant(channelKey);
  }

  async setForChannel(
    channelKey: string,
    token: number,
    root: string,
    entryPath: string,
    entryContent: string,
  ): Promise<HtmlPreviewGrant | null> {
    if (this.activeChannels.get(channelKey) !== token) {
      return null;
    }
    const realRoot = await fs.promises.realpath(root);
    const resolvedEntry = resolveRelativePath(realRoot, entryPath);
    if (!resolvedEntry) {
      throw new Error("Invalid path");
    }
    if (this.activeChannels.get(channelKey) !== token) {
      return null;
    }

    const contentBuffer = Buffer.from(entryContent);
    const existing = this.channelGrants.get(channelKey);
    if (
      existing &&
      existing.root === realRoot &&
      existing.entryPath === resolvedEntry.relativePath &&
      existing.entryContent.equals(contentBuffer)
    ) {
      return { id: existing.id, url: existing.url };
    }

    const id = randomUUID();
    const url = `${HTML_PREVIEW_SCHEME}://${id}/${encodeUrlPath(resolvedEntry.relativePath)}`;
    const stored: StoredHtmlPreviewGrant = {
      entryContent: contentBuffer,
      entryPath: resolvedEntry.relativePath,
      root: realRoot,
    };
    this.deleteChannelGrant(channelKey);
    this.grants.set(id, stored);
    this.channelGrants.set(channelKey, { ...stored, id, url });
    return { id, url };
  }

  isActive(url: string): boolean {
    if (!URL.canParse(url)) {
      return false;
    }
    const parsed = new URL(url);
    return parsed.protocol === `${HTML_PREVIEW_SCHEME}:` && this.grants.has(parsed.hostname);
  }

  clear(): void {
    this.grants.clear();
    this.channelGrants.clear();
    this.activeChannels.clear();
  }

  async respond(requestUrl: string, method = "GET"): Promise<HtmlPreviewResponse> {
    if (method !== "GET") {
      return errorResponse(405, "Method not allowed");
    }

    const url = new URL(requestUrl);
    if (url.protocol !== `${HTML_PREVIEW_SCHEME}:`) {
      return errorResponse(404, "Not found");
    }
    const grant = this.grants.get(url.hostname);
    if (!grant) {
      return errorResponse(404, "Not found");
    }

    const requestedPath = decodeRequestPath(url.pathname);
    const resolved = requestedPath ? resolveRelativePath(grant.root, requestedPath) : null;
    if (!resolved) {
      return errorResponse(403, "Forbidden");
    }

    let body: Buffer;
    if (resolved.relativePath === grant.entryPath) {
      body = grant.entryContent;
    } else {
      let realPath: string;
      try {
        realPath = await fs.promises.realpath(resolved.absolutePath);
      } catch (error) {
        if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
          return errorResponse(404, "Not found");
        }
        throw error;
      }
      if (!isPathWithin(grant.root, realPath)) {
        return errorResponse(403, "Forbidden");
      }
      try {
        body = await fs.promises.readFile(realPath);
      } catch (error) {
        if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "EISDIR")) {
          return errorResponse(404, "Not found");
        }
        throw error;
      }
    }

    return {
      body,
      headers: {
        "Content-Security-Policy": HTML_PREVIEW_CSP,
        "Content-Type": getContentType(resolved.relativePath),
        "X-Content-Type-Options": "nosniff",
      },
      status: 200,
    };
  }

  private deleteChannelGrant(channelKey: string): void {
    const existing = this.channelGrants.get(channelKey);
    if (existing) {
      this.grants.delete(existing.id);
      this.channelGrants.delete(channelKey);
    }
  }
}
