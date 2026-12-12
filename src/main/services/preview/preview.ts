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
import { handleProtocol } from "../../infra/electron/protocol.js";
import type { FrameNavigation, WebRequest } from "../../infra/electron/session.js";
import type { Changes, ChangesSnapshot } from "../changes/index.js";
import type { Errors } from "../errors/index.js";
import type { ExternalUrl } from "../external-url/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { ok } from "../../result.js";
import { getPreviewDiffDocument, getPreviewFileDocument } from "./binary-preview.js";
import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_SCHEME,
  HtmlPreviewGrants,
  readExternalHtmlContent,
  resolveHtmlPreviewEntry,
  toHtmlContent,
} from "./html-preview.js";
import { PDF_PREVIEW_SCHEME, PDF_VIEWER_ORIGIN, PdfPreviewGrants } from "./pdf-preview.js";
import { getFileDocument, toGitDiffDocument } from "./text-preview.js";

interface WorktreePreviewWatcher {
  worktreeId: string;
  filePath: string;
  scope: GitDiffScope | null;
  wasActive: boolean;
  invalidate: () => void;
}

function previewChannelKey(
  worktreeId: string,
  filePath: string,
  scope: GitDiffScope | null,
): string {
  return JSON.stringify([worktreeId, filePath, scope]);
}

// Changes のスナップショット上で、このファイルが変更中または gitignore 配下にあるか。
function isPathTrackedForPreview(
  snapshot: ChangesSnapshot | null,
  filePath: string,
  scope: GitDiffScope | null,
): boolean {
  if (!snapshot) {
    return false;
  }
  if (scope === "base") {
    return snapshot.committedEntries.some((entry) => entry.path === filePath);
  }
  return snapshot.pathStates.some((entry) => {
    if (entry.ignored) {
      return entry.path === filePath || filePath.startsWith(`${entry.path}/`);
    }
    return (
      (entry.conflicted || Boolean(entry.indexStatus) || Boolean(entry.worktreeStatus)) &&
      entry.path === filePath
    );
  });
}

// プレビューに出すファイルの中身・差分・blame と、HTML・PDF の配信の許可。
export class Preview {
  private readonly errors: Errors;
  private readonly externalUrl: ExternalUrl;
  private readonly worktrees: Worktrees;
  private readonly changes: Changes;
  // HTML と PDF のプレビューを専用の protocol で配信する許可。protocol の登録は app が持つ。
  private readonly htmlPreviewGrants = new HtmlPreviewGrants();
  private readonly pdfPreviewGrants = new PdfPreviewGrants();
  private readonly worktreeWatchers = new Set<WorktreePreviewWatcher>();

  constructor(services: {
    errors: Errors;
    externalUrl: ExternalUrl;
    worktrees: Worktrees;
    changes: Changes;
  }) {
    this.errors = services.errors;
    this.externalUrl = services.externalUrl;
    this.worktrees = services.worktrees;
    this.changes = services.changes;

    this.changes.addSnapshotListener((worktreeId) => {
      this.notifyWorktreeWatchers(worktreeId);
    });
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

  clearGrants(): void {
    this.htmlPreviewGrants.clear();
    this.pdfPreviewGrants.clear();
  }

  isActiveHtmlPreviewUrl(url: string): boolean {
    return this.htmlPreviewGrants.isActive(url);
  }

  isExternalFile(filePath: string): boolean {
    return path.isAbsolute(filePath);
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

  // 外部ブラウザを開くのは preload が確認したリンク操作だけ。自動転送やメインフレーム遷移は止める。
  shouldPreventFrameNavigation(navigation: FrameNavigation): boolean {
    if (navigation.isMainFrame) {
      return true;
    }
    // Chromium は内蔵ビューアの子フレームへ PDF の stream URL を読み込む。
    const pdfNavigation =
      this.pdfPreviewGrants.isActive(navigation.url) ||
      (navigation.frameUrls[1] === `${PDF_VIEWER_ORIGIN}/index.html` &&
        navigation.url.startsWith(`${PDF_VIEWER_ORIGIN}/`));
    if (pdfNavigation) {
      return false;
    }
    return this.isPdfFrame(navigation.frameUrls) || !this.isHtmlPreviewUrl(navigation.url);
  }

  attachPreview(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | null,
    invalidate: () => void,
  ): () => void {
    return this.attachWorktreeWatcher(worktreeId, filePath, scope, invalidate);
  }

  attachHtmlPreview(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | null,
    invalidate: () => void,
  ): () => void {
    const key = previewChannelKey(worktreeId, filePath, scope);
    this.htmlPreviewGrants.openChannel(key);
    const detachWatcher = this.attachWorktreeWatcher(worktreeId, filePath, scope, invalidate);
    return () => {
      detachWatcher();
      this.htmlPreviewGrants.closeChannel(key);
    };
  }

  attachPdfPreview(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | null,
    invalidate: () => void,
  ): () => void {
    const key = previewChannelKey(worktreeId, filePath, scope);
    this.pdfPreviewGrants.openChannel(key);
    const detachWatcher = this.attachWorktreeWatcher(worktreeId, filePath, scope, invalidate);
    return () => {
      detachWatcher();
      this.pdfPreviewGrants.closeChannel(key);
    };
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

  // 画像・音声・動画の前後の版。中身ではなく、読み取り元と版の識別子を返す。
  mediaDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<PreviewDiffDocument | null>> {
    return this.loadMediaDocument(worktreeId, filePath, scope);
  }

  async htmlPreview(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<HtmlPreviewGrant | null>> {
    const key = previewChannelKey(worktreeId, filePath, scope ?? null);
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      this.htmlPreviewGrants.clearChannelGrant(key);
      return ok(null);
    }
    try {
      const [entry, content] = await Promise.all([
        resolveHtmlPreviewEntry(worktreePath, filePath),
        path.isAbsolute(filePath)
          ? readExternalHtmlContent(filePath)
          : this.changes
              .readCurrentDiffContent(worktreePath, filePath, scope)
              .then((buffer) => toHtmlContent(buffer)),
      ]);
      if (!entry || content === null) {
        this.htmlPreviewGrants.clearChannelGrant(key);
        return ok(null);
      }
      return ok(await this.htmlPreviewGrants.setForChannel(key, entry.root, entry.path, content));
    } catch (error) {
      return this.errors.failAndReport(
        this.errors.toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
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

  async pdfPreview(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<PdfPreviewOutcome>> {
    const key = previewChannelKey(worktreeId, filePath, scope ?? null);
    // PDF のビューアに渡すのは .pdf のファイルだけ。
    if (path.extname(filePath).toLowerCase() !== ".pdf") {
      this.pdfPreviewGrants.clearChannelGrant(key);
      return ok({ kind: "unavailable" });
    }
    const result = await this.loadMediaDocument(worktreeId, filePath, scope);
    if (!result.ok) {
      return result;
    }
    const source = result.data?.current ?? result.data?.original;
    if (!source) {
      this.pdfPreviewGrants.clearChannelGrant(key);
      return ok({ kind: "unavailable" });
    }
    try {
      return ok(
        await this.pdfPreviewGrants.setForChannel(key, source.absolutePath, source.contentId),
      );
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error));
    }
  }

  private async loadMediaDocument(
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

  private attachWorktreeWatcher(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | null,
    invalidate: () => void,
  ): () => void {
    if (path.isAbsolute(filePath)) {
      return () => {};
    }
    const watcher: WorktreePreviewWatcher = {
      worktreeId,
      filePath,
      scope,
      wasActive: isPathTrackedForPreview(
        this.changes.getCachedSnapshot(worktreeId),
        filePath,
        scope,
      ),
      invalidate,
    };
    this.worktreeWatchers.add(watcher);
    return () => {
      this.worktreeWatchers.delete(watcher);
    };
  }

  private notifyWorktreeWatchers(worktreeId: string): void {
    const snapshot = this.changes.getCachedSnapshot(worktreeId);
    for (const watcher of this.worktreeWatchers) {
      if (watcher.worktreeId !== worktreeId) {
        continue;
      }
      const isActive = isPathTrackedForPreview(snapshot, watcher.filePath, watcher.scope);
      if (isActive || watcher.wasActive) {
        watcher.invalidate();
      }
      watcher.wasActive = isActive;
    }
  }

  private isHtmlPreviewUrl(url: string): boolean {
    return URL.canParse(url) && new URL(url).protocol === `${HTML_PREVIEW_SCHEME}:`;
  }

  // PDF のプレビューか、その中の内蔵ビューアのフレームか。frameUrls はフレームと、その親の URL。
  private isPdfFrame(frameUrls: readonly string[]): boolean {
    return frameUrls.some(
      (url) => url.startsWith(`${PDF_PREVIEW_SCHEME}:`) || url.startsWith(`${PDF_VIEWER_ORIGIN}/`),
    );
  }
}
