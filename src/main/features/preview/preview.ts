import path from "path";
import type { GitDiffScope } from "../../../shared/changes.js";
import type { Result } from "../../../shared/ipc.js";
import type {
  GitBlame,
  GitDiffDocument,
  HtmlPreviewGrant,
  PdfPreviewOutcome,
  PreviewDiffDocument,
} from "../../../shared/preview.js";
import { getGitBlame, getGitCommitMessage } from "../../infra/git/blame.js";
import { getFileDocument, getGitDiffDocument } from "../../infra/git/diff.js";
import { openExternalUrl } from "../external-url/index.js";
import { resolveHtmlPreviewEntry } from "../worktree-files/index.js";
import { resolveWorktreeRoot } from "../worktrees/index.js";
import { getPreviewDiffDocument, getPreviewFileDocument } from "./binary-preview.js";
import { HtmlPreviewGrants } from "./html-preview.js";
import { PdfPreviewGrants } from "./pdf-preview.js";
import { fail, ok, toAppError, type Errors } from "../errors/index.js";

const worktreeUnavailable = {
  code: "invalid_path",
  message: "Selected worktree is no longer available.",
} as const;

// プレビューに出すファイルの中身・差分・blame と、HTML・PDF の配信の許可。
export class Preview {
  private readonly errors: Errors;
  // HTML と PDF のプレビューを専用の protocol で配信する許可。protocol の登録は app が持つ。
  private readonly htmlPreviewGrants = new HtmlPreviewGrants();
  private readonly pdfPreviewGrants = new PdfPreviewGrants();

  constructor(features: { errors: Errors }) {
    this.errors = features.errors;
  }

  getHtmlPreviewGrants(): HtmlPreviewGrants {
    return this.htmlPreviewGrants;
  }

  getPdfPreviewGrants(): PdfPreviewGrants {
    return this.pdfPreviewGrants;
  }

  async diffDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<GitDiffDocument | null>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      // worktree 外のファイル (絶対パス) は git が絡まない。
      // 差分なしの単純表示にする (scope は来ない前提だが、来ても無視する)。
      if (path.isAbsolute(filePath)) {
        return ok(await getFileDocument(filePath));
      }
      return ok(await getGitDiffDocument(worktreePath, filePath, scope));
    } catch (error) {
      // 外部ファイルの読み取り失敗 (EACCES 等) は git の失敗ではないのでラベルを分ける。
      // Result の失敗として返し、renderer の表示を Loading のままにしない。
      return this.errors.failAndReport(
        toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
  }

  async blame(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<GitBlame | null>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    // worktree 外のファイル (絶対パス) は git の履歴を持たない。
    if (!worktreePath || path.isAbsolute(filePath)) {
      return ok(null);
    }
    try {
      return ok(await getGitBlame(worktreePath, filePath, scope));
    } catch (error) {
      return this.errors.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  async commitMessage(worktreeId: string, oid: string): Promise<Result<string | null>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      return ok(await getGitCommitMessage(worktreePath, oid));
    } catch (error) {
      return this.errors.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  // 画像・音声・動画・PDF の前後の版。中身ではなく、読み取り元と版の識別子を返す。
  async mediaDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<PreviewDiffDocument | null>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      if (path.isAbsolute(filePath)) {
        return ok(await getPreviewFileDocument(filePath));
      }
      return ok(await getPreviewDiffDocument(worktreePath, filePath, scope));
    } catch (error) {
      return this.errors.failAndReport(
        toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
  }

  async createHtmlPreview(
    worktreeId: string,
    filePath: string,
    content: string,
  ): Promise<Result<HtmlPreviewGrant>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return fail(worktreeUnavailable);
    }
    const entry = await resolveHtmlPreviewEntry(worktreePath, filePath);
    if (!entry) {
      return fail({
        code: "invalid_path",
        message: "HTML preview file is no longer available.",
      });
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
    void openExternalUrl(parsed.href).catch((error: unknown) => {
      this.errors.recordAppError(toAppError(error));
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
