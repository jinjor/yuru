import path from "path";
import type { GitDiffScope } from "../../../shared/changes.js";
import type { Result } from "../../../shared/result.js";
import type {
  GitBlame,
  GitDiffDocument,
  HtmlPreviewGrant,
  PdfPreviewOutcome,
  PreviewDiffDocument,
} from "../../../shared/preview.js";
import { getGitBlame, getGitCommitMessage } from "../../infra/git/blame.js";
import type { Changes } from "../changes/index.js";
import type { ExternalUrl } from "../external-url/index.js";
import type { WorktreeFiles } from "../worktree-files/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { getPreviewDiffDocument, getPreviewFileDocument } from "./binary-preview.js";
import { handleProtocol } from "../../infra/electron/protocol.js";
import type { WebRequest } from "../../infra/electron/session.js";
import { HTML_PREVIEW_CSP, HTML_PREVIEW_SCHEME, HtmlPreviewGrants } from "./html-preview.js";
import { PDF_PREVIEW_SCHEME, PDF_VIEWER_ORIGIN, PdfPreviewGrants } from "./pdf-preview.js";
import { getFileDocument, toGitDiffDocument } from "./text-preview.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

// プレビューに出すファイルの中身・差分・blame と、HTML・PDF の配信の許可。
export class Preview {
  private readonly errors: Errors;
  private readonly externalUrl: ExternalUrl;
  private readonly worktrees: Worktrees;
  private readonly worktreeFiles: WorktreeFiles;
  private readonly changes: Changes;
  // HTML と PDF のプレビューを専用の protocol で配信する許可。protocol の登録は app が持つ。
  private readonly htmlPreviewGrants = new HtmlPreviewGrants();
  private readonly pdfPreviewGrants = new PdfPreviewGrants();

  constructor(services: {
    errors: Errors;
    externalUrl: ExternalUrl;
    worktrees: Worktrees;
    worktreeFiles: WorktreeFiles;
    changes: Changes;
  }) {
    this.errors = services.errors;
    this.externalUrl = services.externalUrl;
    this.worktrees = services.worktrees;
    this.worktreeFiles = services.worktreeFiles;
    this.changes = services.changes;
  }

  getHtmlPreviewGrants(): HtmlPreviewGrants {
    return this.htmlPreviewGrants;
  }

  getPdfPreviewGrants(): PdfPreviewGrants {
    return this.pdfPreviewGrants;
  }

  // HTML と PDF のプレビューを、許可した分だけ専用の protocol で配信する。
  registerProtocols(): void {
    handleProtocol(PDF_PREVIEW_SCHEME, (request) =>
      this.pdfPreviewGrants.respond(request.url, request.method),
    );
    handleProtocol(HTML_PREVIEW_SCHEME, async (request) => {
      try {
        const response = await this.htmlPreviewGrants.respond(request.url, request.method);
        return new Response(new Uint8Array(response.body), {
          headers: response.headers,
          status: response.status,
        });
      } catch (error) {
        this.errors.recordAppError(this.errors.toAppError(error));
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

  // PDF の画面から出たリクエストは、内蔵ビューアのリソースと有効な PDF だけを通す。HTTP・file・
  // 別のプレビューも止める。
  shouldCancelRequest(request: WebRequest): boolean {
    const fromPdf =
      this.isPdfFrame(request.frameUrls) ||
      request.initiatorOrigin?.startsWith(`${PDF_PREVIEW_SCHEME}:`) ||
      request.initiatorOrigin === PDF_VIEWER_ORIGIN;
    if (!fromPdf) {
      return false;
    }
    const allowed =
      this.pdfPreviewGrants.isActive(request.url) ||
      request.url.startsWith(`${PDF_VIEWER_ORIGIN}/`) ||
      request.url.startsWith("chrome://resources/");
    return !allowed;
  }

  isHtmlPreviewUrl(url: string): boolean {
    return URL.canParse(url) && new URL(url).protocol === `${HTML_PREVIEW_SCHEME}:`;
  }

  // PDF のプレビューか、その中の内蔵ビューアのフレームか。frameUrls はフレームと、その親の URL。
  isPdfFrame(frameUrls: readonly string[]): boolean {
    return frameUrls.some(
      (url) => url.startsWith(`${PDF_PREVIEW_SCHEME}:`) || url.startsWith(`${PDF_VIEWER_ORIGIN}/`),
    );
  }

  async diffDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<GitDiffDocument | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      // worktree 外のファイル (絶対パス) は git が絡まない。
      // 差分なしの単純表示にする (scope は来ない前提だが、来ても無視する)。
      if (path.isAbsolute(filePath)) {
        return ok(await getFileDocument(filePath));
      }
      const buffers = await this.changes.loadDiffBuffers(worktreePath, filePath, scope);
      return ok(toGitDiffDocument(filePath, buffers));
    } catch (error) {
      // 外部ファイルの読み取り失敗 (EACCES 等) は git の失敗ではないのでラベルを分ける。
      // Result の失敗として返し、renderer の表示を Loading のままにしない。
      return this.errors.failAndReport(
        this.errors.toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
  }

  async blame(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<GitBlame | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    // worktree 外のファイル (絶対パス) は git の履歴を持たない。
    if (!worktreePath || path.isAbsolute(filePath)) {
      return ok(null);
    }
    try {
      const content = await this.changes.readCurrentDiffContent(worktreePath, filePath, scope);
      if (content === null) {
        return ok(null);
      }
      return ok(await getGitBlame(worktreePath, filePath, content));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }
  }

  async commitMessage(worktreeId: string, oid: string): Promise<Result<string | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      return ok(await getGitCommitMessage(worktreePath, oid));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }
  }

  // 画像・音声・動画・PDF の前後の版。中身ではなく、読み取り元と版の識別子を返す。
  async mediaDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<PreviewDiffDocument | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      if (path.isAbsolute(filePath)) {
        return ok(await getPreviewFileDocument(filePath));
      }
      const sources = await this.changes.resolveDiffSources(worktreePath, filePath, scope);
      return ok(await getPreviewDiffDocument(worktreePath, filePath, sources));
    } catch (error) {
      return this.errors.failAndReport(
        this.errors.toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
  }

  async createHtmlPreview(
    worktreeId: string,
    filePath: string,
    content: string,
  ): Promise<Result<HtmlPreviewGrant>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail(null);
    }
    const entry = await this.worktreeFiles.resolveHtmlPreviewEntry(worktreePath, filePath);
    if (!entry) {
      return fail(null);
    }
    return ok(await this.htmlPreviewGrants.create(entry.root, entry.path, content));
  }

  // HTML プレビューの中で利用者が押したリンクを、既定ブラウザで開く。送ってくるのは、iframe の
  // 中で動く preload だけ。preload は HTML のスクリプトから触れない環境で、本物のクリックかを
  // 確かめてから送る。HTML のスクリプト自身には、この IPC を使う手段を渡していない。
  openHtmlPreviewLink(url: string): void {
    if (!URL.canParse(url)) {
      return;
    }
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return;
    }
    void this.externalUrl.open(parsed.href).catch((error: unknown) => {
      this.errors.recordAppError(this.errors.toAppError(error));
    });
  }

  releaseHtmlPreview(grantId: string): void {
    this.htmlPreviewGrants.release(grantId);
  }

  async createPdfPreview(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<PdfPreviewOutcome>> {
    // PDF のビューアに渡すのは .pdf のファイルだけ。
    if (path.extname(filePath).toLowerCase() !== ".pdf") {
      return ok({ kind: "unavailable" });
    }
    const result = await this.mediaDocument(worktreeId, filePath, scope);
    if (!result.ok) {
      return result;
    }
    const source = result.data?.current ?? result.data?.original;
    return ok(
      source ? await this.pdfPreviewGrants.create(source.absolutePath) : { kind: "unavailable" },
    );
  }

  releasePdfPreview(grantId: string): void {
    this.pdfPreviewGrants.release(grantId);
  }
}
