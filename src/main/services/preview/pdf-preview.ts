import { randomUUID } from "crypto";
import fs from "fs";
import type { PdfPreviewOutcome } from "../../../shared/preview.js";

const MAX_PDF_PREVIEW_BYTES = 50 * 1024 * 1024;

export const PDF_PREVIEW_SCHEME = "yuru-preview-pdf";
export const PDF_VIEWER_ORIGIN = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai";

// PDF は Chromium のビューアで開く。HTML として解釈させず、文書からの通信・フォームを拒否する。
const headers = {
  "Content-Type": "application/pdf",
  "Content-Disposition": "inline",
  // script-src はブラウザが内部生成する plugin 制御スクリプトにも適用されるため制限しない。
  // PDF 内の JavaScript は内蔵ビューアの javascript="block" で無効になる (E2E で確認する)。
  "Content-Security-Policy": "connect-src 'none'; form-action 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

interface ChannelPdfPreviewGrant {
  id: string;
  url: string;
  absolutePath: string;
  contentId: string;
}

type ReadPdfResult =
  | { kind: "body"; body: Buffer }
  | { kind: "too-large"; maxBytes: number }
  | { kind: "unavailable" };

async function readPdfFile(absolutePath: string): Promise<ReadPdfResult> {
  // stat 後のファイル差替えで symlink を辿らない。open 済みの同じファイルだけを読む。
  const file = await fs.promises.open(
    absolutePath,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) {
      return { kind: "unavailable" };
    }
    if (stat.size > MAX_PDF_PREVIEW_BYTES) {
      return { kind: "too-large", maxBytes: MAX_PDF_PREVIEW_BYTES };
    }
    // 読込み中にファイルが伸びても無制限にメモリを使わない。
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) {
        break;
      }
      length += bytesRead;
    }
    if (length !== stat.size) {
      return { kind: "unavailable" };
    }
    return { kind: "body", body: buffer.subarray(0, length) };
  } finally {
    await file.close();
  }
}

/** 選択された PDF だけを配信する。ディレクトリや実パスはビューアに公開しない。 */
export class PdfPreviewGrants {
  private readonly grants = new Map<string, Buffer>();
  private readonly channelGrants = new Map<string, ChannelPdfPreviewGrant>();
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
    absolutePath: string,
    contentId: string,
  ): Promise<PdfPreviewOutcome> {
    if (this.activeChannels.get(channelKey) !== token) {
      return { kind: "unavailable" };
    }
    const existing = this.channelGrants.get(channelKey);
    if (existing && existing.absolutePath === absolutePath && existing.contentId === contentId) {
      return { kind: "ready", grant: { id: existing.id, url: existing.url } };
    }

    const result = await readPdfFile(absolutePath);
    if (this.activeChannels.get(channelKey) !== token) {
      return { kind: "unavailable" };
    }
    if (result.kind !== "body") {
      this.deleteChannelGrant(channelKey);
      return result;
    }

    const id = randomUUID();
    const url = `${PDF_PREVIEW_SCHEME}://${id}/document.pdf`;
    this.deleteChannelGrant(channelKey);
    this.grants.set(id, result.body);
    this.channelGrants.set(channelKey, { id, url, absolutePath, contentId });
    return { kind: "ready", grant: { id, url } };
  }

  clear(): void {
    this.grants.clear();
    this.channelGrants.clear();
    this.activeChannels.clear();
  }

  isActive(url: string): boolean {
    return this.findGrant(url) !== null;
  }

  respond(url: string, method: string): Response {
    const body = method === "GET" ? this.findGrant(url) : null;
    if (!body) {
      return new Response("Not found", { status: 404 });
    }
    return new Response(new Uint8Array(body), { headers });
  }

  private findGrant(url: string): Buffer | null {
    if (!URL.canParse(url)) {
      return null;
    }
    const parsed = new URL(url);
    if (parsed.protocol !== `${PDF_PREVIEW_SCHEME}:` || parsed.pathname !== "/document.pdf") {
      return null;
    }
    return this.grants.get(parsed.hostname) ?? null;
  }

  private deleteChannelGrant(channelKey: string): void {
    const existing = this.channelGrants.get(channelKey);
    if (existing) {
      this.grants.delete(existing.id);
      this.channelGrants.delete(channelKey);
    }
  }
}
