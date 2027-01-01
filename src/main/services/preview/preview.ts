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
  resolveHtmlFileForBrowser,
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

interface BlameWatcher {
  worktreeId: string;
  filePath: string;
  sourceKey: string;
  invalidate: () => void;
}

function buildBlameSourceKey(snapshot: ChangesSnapshot | null, filePath: string): string {
  return JSON.stringify([
    snapshot?.gitState.pathStates.find((entry) => entry.path === filePath) ?? null,
    snapshot?.headSha ?? null,
  ]);
}

function buildPreviewChannelKey(
  worktreeId: string,
  filePath: string,
  scope: GitChangeScope | null,
): string {
  return JSON.stringify([worktreeId, filePath, scope]);
}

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

export class Preview {
  private readonly errors: Errors;
  private readonly externalUrl: ExternalUrl;
  private readonly worktrees: Worktrees;
  private readonly changes: Changes;
  private readonly gitHub: GitHub;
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

  shouldPreventFrameNavigation(navigation: FrameNavigation): boolean {
    if (navigation.isMainFrame) {
      return true;
    }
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
    const key = buildPreviewChannelKey(worktreeId, filePath, scope);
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
    const key = buildPreviewChannelKey(worktreeId, filePath, scope);
    this.pdfPreviewGrants.openChannel(key);
    const detachWatcher = this.attachWorktreeWatcher(worktreeId, filePath, scope, invalidate);
    return () => {
      detachWatcher();
      this.pdfPreviewGrants.closeChannel(key);
    };
  }

  async loadDiffDocument(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<GitDiffDocument | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    if (path.isAbsolute(filePath)) {
      return await getFileDocument(filePath);
    }
    const buffers = await this.changes.loadDiffBuffers(worktreePath, filePath, scope);
    return buildGitDiffDocument(filePath, buffers);
  }

  async loadBlame(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<GitBlame | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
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

  async loadCommitMessage(worktreeId: string, oid: string): Promise<string | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    return await getGitCommitMessage(worktreePath, oid);
  }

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

  async loadHtmlPreview(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<HtmlPreviewGrant | null> {
    const key = buildPreviewChannelKey(worktreeId, filePath, scope);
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

  async openHtmlInBrowser(worktreeId: string, filePath: string): Promise<void> {
    const worktreePath = path.isAbsolute(filePath)
      ? null
      : await this.worktrees.resolveRoot(worktreeId);
    const absolutePath = await resolveHtmlFileForBrowser(worktreePath, filePath);
    if (!absolutePath) {
      throw new Error(`HTML file is not available: ${filePath}`);
    }
    await this.externalUrl.openFileInBrowser(absolutePath);
  }

  async loadPdfPreview(
    worktreeId: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<PdfPreviewOutcome> {
    const key = buildPreviewChannelKey(worktreeId, filePath, scope);
    const token = this.pdfPreviewGrants.beginLoad(key);
    if (token === null) {
      return { kind: "unavailable" };
    }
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

  async loadMediaDocument(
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

  private isPdfFrame(frameAndParentUrls: readonly string[]): boolean {
    return frameAndParentUrls.some(
      (url) => url.startsWith(`${PDF_PREVIEW_SCHEME}:`) || url.startsWith(`${PDF_VIEWER_ORIGIN}/`),
    );
  }
}
