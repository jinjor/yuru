import path from "path";
import type { GitChangeScope } from "../../../shared/changes.js";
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
import type { GitHub } from "../github/index.js";
import type { PullRequestSummary } from "../../../shared/github.js";
import type { Worktrees } from "../worktrees/index.js";
import { getPreviewDiffDocument, getPreviewFileDocument } from "./binary-preview.js";
import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_SCHEME,
  HtmlPreviewGrants,
  readExternalHtmlContent,
  resolveHtmlPreviewEntry,
  decodeHtmlContent,
} from "./html-preview.js";
import { PDF_PREVIEW_SCHEME, PDF_VIEWER_ORIGIN, PdfPreviewGrants } from "./pdf-preview.js";
import { getFileDocument, buildGitDiffDocument } from "./text-preview.js";

interface WorktreePreviewWatcher {
  worktreeId: string;
  filePath: string;
  scope: GitChangeScope | null;
  wasActive: boolean;
  invalidate: () => void;
}

// blame の購読 1 件。再取得は、そのファイルの Git の状態 (pathStates) と HEAD の変化だけで
// 判定する。rebase や amend で commit が作り直されると、ファイルに変更が無くても変わる。
// WONTFIX: 同じ行数の別箇所編集では本文と blame が食い違いうるが、本文キャッシュや
// diffDocument との結合を増やさないため割り切る。
interface BlameWatcher {
  worktreeId: string;
  filePath: string;
  // 前回見た、そのファイルの Git の状態と HEAD。
  sourceKey: string;
  invalidate: () => void;
}

// blame を読み直すかを決める、そのファイルの Git の状態と HEAD。
function buildBlameSourceKey(snapshot: ChangesSnapshot | null, filePath: string): string {
  return JSON.stringify([
    snapshot?.gitState.pathStates.find((entry) => entry.path === filePath) ?? null,
    snapshot?.headSha ?? null,
  ]);
}

function previewChannelKey(
  worktreeId: string,
  filePath: string,
  scope: GitChangeScope | null,
): string {
  return JSON.stringify([worktreeId, filePath, scope]);
}

// Changes のスナップショット上で、このファイルが変更中または gitignore 配下にあるか。
function isPreviewAffectedBySnapshot(
  snapshot: ChangesSnapshot | null,
  filePath: string,
  scope: GitChangeScope | null,
): boolean {
  if (!snapshot) {
    return false;
  }
  if (scope === "committed") {
    return snapshot.committedEntries.some((entry) => entry.path === filePath);
  }
  if (snapshot.gitState.changedPaths.includes(filePath)) {
    return true;
  }
  return snapshot.gitState.pathStates.some(
    (entry) => entry.ignored && (entry.path === filePath || filePath.startsWith(`${entry.path}/`)),
  );
}

// プレビューに出すファイルの中身・差分・blame と、HTML・PDF の配信の許可。
export class Preview {
  private readonly errors: Errors;
  private readonly externalUrl: ExternalUrl;
  private readonly worktrees: Worktrees;
  private readonly changes: Changes;
  private readonly gitHub: GitHub;
  // HTML と PDF のプレビューを専用の protocol で配信する許可。protocol の登録は app が持つ。
  private readonly htmlPreviewGrants = new HtmlPreviewGrants();
  private readonly pdfPreviewGrants = new PdfPreviewGrants();
  private readonly worktreeWatchers = new Set<WorktreePreviewWatcher>();
  private readonly blameWatchers = new Set<BlameWatcher>();

  constructor(services: {
    errors: Errors;
    externalUrl: ExternalUrl;
    worktrees: Worktrees;
    changes: Changes;
    gitHub: GitHub;
  }) {
    this.errors = services.errors;
    this.externalUrl = services.externalUrl;
    this.worktrees = services.worktrees;
    this.changes = services.changes;
    this.gitHub = services.gitHub;

    this.changes.addSnapshotListener((worktreeId) => {
      this.notifyWorktreeWatchers(worktreeId);
      this.notifyBlameWatchers(worktreeId);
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
        this.errors.recordAppError(this.errors.formatAppError(error));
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
    scope: GitChangeScope | null,
    invalidate: () => void,
  ): () => void {
    return this.attachWorktreeWatcher(worktreeId, filePath, scope, invalidate);
  }

  attachHtmlPreview(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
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
    scope: GitChangeScope | null,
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
    scope: GitChangeScope | null,
  ): Promise<GitDiffDocument | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    // worktree 外のファイル (絶対パス) は git が絡まない。
    // 差分なしの単純表示にする (scope は来ない前提だが、来ても無視する)。
    if (path.isAbsolute(filePath)) {
      return await getFileDocument(filePath);
    }
    const buffers = await this.changes.loadDiffBuffers(worktreePath, filePath, scope);
    return buildGitDiffDocument(filePath, buffers);
  }

  async blameFile(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<GitBlame | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    // worktree 外のファイル (絶対パス) は git の履歴を持たない。
    if (!worktreePath || path.isAbsolute(filePath)) {
      return null;
    }
    const content = await this.changes.readCurrentDiffContent(worktreePath, filePath, scope);
    if (content === null) {
      return null;
    }
    return await getGitBlame(worktreePath, filePath, content);
  }

  attachBlame(worktreeId: string, filePath: string, invalidate: () => void): () => void {
    if (path.isAbsolute(filePath)) {
      return () => {};
    }
    const watcher: BlameWatcher = {
      worktreeId,
      filePath,
      sourceKey: buildBlameSourceKey(this.changes.getCachedSnapshot(worktreeId), filePath),
      invalidate,
    };
    this.blameWatchers.add(watcher);
    return () => {
      this.blameWatchers.delete(watcher);
    };
  }

  async commitMessage(worktreeId: string, oid: string): Promise<string | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    return await getGitCommitMessage(worktreePath, oid);
  }

  // blame のカードに出す、その commit を含む PR。worktree の repo が GitHub に無ければ null。
  async findPullRequestsContainingCommit(
    worktreeId: string,
    oid: string,
  ): Promise<PullRequestSummary[] | null> {
    const repo = this.worktrees.findWorktreeRepo(worktreeId);
    if (!repo) {
      return null;
    }
    return await this.gitHub.findPullRequestsContainingCommit(repo.repoPath, oid);
  }

  // 画像・音声・動画の前後の版。中身ではなく、読み取り元と版の識別子を返す。
  mediaDocument(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<PreviewDiffDocument | null> {
    return this.loadMediaDocument(worktreeId, filePath, scope);
  }

  async htmlPreview(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<HtmlPreviewGrant | null> {
    const key = previewChannelKey(worktreeId, filePath, scope);
    const token = this.htmlPreviewGrants.beginLoad(key);
    if (token === null) {
      return null;
    }
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      this.htmlPreviewGrants.clearChannelGrant(key, token);
      return null;
    }
    const [entry, content] = await Promise.all([
      resolveHtmlPreviewEntry(worktreePath, filePath),
      path.isAbsolute(filePath)
        ? readExternalHtmlContent(filePath)
        : this.changes
            .readCurrentDiffContent(worktreePath, filePath, scope)
            .then((buffer) => decodeHtmlContent(buffer)),
    ]);
    if (!entry || content === null) {
      this.htmlPreviewGrants.clearChannelGrant(key, token);
      return null;
    }
    return await this.htmlPreviewGrants.setForChannel(key, token, entry.root, entry.path, content);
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
    void this.externalUrl.openExternalUrl(parsed.href).catch((error: unknown) => {
      this.errors.recordAppError(this.errors.formatAppError(error));
    });
  }

  async pdfPreview(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<PdfPreviewOutcome> {
    const key = previewChannelKey(worktreeId, filePath, scope);
    const token = this.pdfPreviewGrants.beginLoad(key);
    if (token === null) {
      return { kind: "unavailable" };
    }
    // PDF のビューアに渡すのは .pdf のファイルだけ。
    if (path.extname(filePath).toLowerCase() !== ".pdf") {
      this.pdfPreviewGrants.clearChannelGrant(key, token);
      return { kind: "unavailable" };
    }
    const document = await this.loadMediaDocument(worktreeId, filePath, scope);
    const source = document?.current ?? document?.original;
    if (!source) {
      this.pdfPreviewGrants.clearChannelGrant(key, token);
      return { kind: "unavailable" };
    }
    return await this.pdfPreviewGrants.setForChannel(
      key,
      token,
      source.absolutePath,
      source.contentId,
    );
  }

  private async loadMediaDocument(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<PreviewDiffDocument | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    if (path.isAbsolute(filePath)) {
      return await getPreviewFileDocument(filePath);
    }
    const sources = await this.changes.resolveDiffSources(worktreePath, filePath, scope);
    return await getPreviewDiffDocument(worktreePath, filePath, sources);
  }

  private attachWorktreeWatcher(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
    invalidate: () => void,
  ): () => void {
    if (path.isAbsolute(filePath)) {
      return () => {};
    }
    const watcher: WorktreePreviewWatcher = {
      worktreeId,
      filePath,
      scope,
      wasActive: isPreviewAffectedBySnapshot(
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
      const isActive = isPreviewAffectedBySnapshot(snapshot, watcher.filePath, watcher.scope);
      if (isActive || watcher.wasActive) {
        watcher.invalidate();
      }
      watcher.wasActive = isActive;
    }
  }

  private notifyBlameWatchers(worktreeId: string): void {
    const snapshot = this.changes.getCachedSnapshot(worktreeId);
    for (const watcher of this.blameWatchers) {
      if (watcher.worktreeId !== worktreeId) {
        continue;
      }
      const sourceKey = buildBlameSourceKey(snapshot, watcher.filePath);
      if (sourceKey !== watcher.sourceKey) {
        watcher.sourceKey = sourceKey;
        watcher.invalidate();
      }
    }
  }

  private isHtmlPreviewUrl(url: string): boolean {
    return URL.canParse(url) && new URL(url).protocol === `${HTML_PREVIEW_SCHEME}:`;
  }

  // PDF のプレビューか、その中の内蔵ビューアのフレームか。
  private isPdfFrame(frameAndParentUrls: readonly string[]): boolean {
    return frameAndParentUrls.some(
      (url) => url.startsWith(`${PDF_PREVIEW_SCHEME}:`) || url.startsWith(`${PDF_VIEWER_ORIGIN}/`),
    );
  }
}
