import path from "path";
import type { FileTreeNode, PathTarget } from "../../../shared/worktree-files.js";
import type { Result } from "../../../shared/result.js";
import { isErrnoException } from "../../infra/errno.js";
import { popupMenu } from "../../infra/menu.js";
import type { Repos } from "../repos/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  listAllFiles,
  listDirectory,
  readWorktreeFile,
  resolveHtmlPreviewEntry,
  resolvePathTarget,
  writeFile,
} from "./file-io.js";
import { pathMenuItems } from "./path-menu.js";
import { addRecentFile, loadRecentFiles } from "./recent-files.js";
import { FileTreeWatcher } from "./tree-watcher.js";
import { resolvePathUnderRoot } from "./utils.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

// Files のツリーの根は renderer から来る。相対パスだと main の cwd 基準で解決されてしまうので拒否する。
function assertAbsoluteTreeRoot(rootPath: string): void {
  if (!path.isAbsolute(rootPath)) {
    throw new Error("File tree root must be an absolute path");
  }
}

// worktree のファイルの一覧・読み書き・監視と、最近開いたファイル。
export class WorktreeFiles {
  private readonly errors: Errors;
  private readonly repos: Repos;
  private readonly worktrees: Worktrees;
  private readonly fileTreeWatcher = new FileTreeWatcher();

  constructor(services: { errors: Errors; repos: Repos; worktrees: Worktrees }) {
    this.errors = services.errors;
    this.repos = services.repos;
    this.worktrees = services.worktrees;
    this.worktrees.addRemovalListener({
      onRemoved: (_worktreeId, worktreePath) => {
        this.fileTreeWatcher.stopRoot(worktreePath);
      },
    });
  }

  // HTML のプレビューで配信する root と、その中の入口のファイル。ファイルでなければ null。
  resolveHtmlPreviewEntry(
    workingRoot: string,
    filePath: string,
  ): Promise<{ root: string; path: string } | null> {
    return resolveHtmlPreviewEntry(workingRoot, filePath);
  }

  async listDirectory(
    rootPath: string,
    relativePath: string,
  ): Promise<Result<FileTreeNode[] | null>> {
    try {
      assertAbsoluteTreeRoot(rootPath);
      return ok(await listDirectory(rootPath, relativePath));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error));
    }
  }

  async listAll(worktreeId: string): Promise<Result<string[]>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok([]);
    }
    try {
      return ok(await listAllFiles(worktreePath));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }
  }

  listRecent(worktreeId: string): Result<string[]> {
    const repo = this.repos.findByWorktreeId(worktreeId);
    if (!repo) {
      return ok([]);
    }
    try {
      return ok(loadRecentFiles(repo.repoPath));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error));
    }
  }

  recordRecent(worktreeId: string, filePath: string): void {
    // 履歴は repo 単位で、worktree をまたいで同じ相対パスを指す。worktree の外を指す
    // 絶対パス (ターミナルのリンクから開いた場合) は他の worktree で開き直せないので残さない。
    if (path.isAbsolute(filePath)) {
      return;
    }
    const repo = this.repos.findByWorktreeId(worktreeId);
    if (!repo) {
      return;
    }
    addRecentFile(repo.repoPath, filePath);
  }

  async read(worktreeId: string, filePath: string): Promise<Result<string | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail(null);
    }
    try {
      return ok(await readWorktreeFile(worktreePath, filePath));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error));
    }
  }

  async write(worktreeId: string, filePath: string, content: string): Promise<Result<void>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail(null);
    }
    try {
      await writeFile(worktreePath, filePath, content);
      return ok(undefined);
    } catch (error) {
      // 編集中に削除された等で対象が無いのは想定内の競合。error center に出さず静かに失敗。
      if (isErrnoException(error) && error.code === "ENOENT") {
        return fail(null);
      }
      return this.errors.failAndReport(this.errors.toAppError(error));
    }
  }

  async resolvePathTarget(worktreeId: string, targetPath: string): Promise<PathTarget | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    return await resolvePathTarget(worktreePath, targetPath);
  }

  // 右ペインのパス (worktree 内は worktree 基準の相対パス、外は絶対パス) の右クリックメニューを出す。
  // worktree が無くなっていれば何もしない。
  async showPathMenu(worktreeId: string, filePath: string): Promise<void> {
    const paths = await this.resolveFilePaths(worktreeId, filePath);
    if (!paths) {
      return;
    }
    popupMenu(pathMenuItems(paths.absolutePath, paths.relativePath));
  }

  // 右ペインのパスの、絶対パスと相対パス。worktree 外のファイルに相対パスは無い。
  // worktree が無くなっていれば null。
  private async resolveFilePaths(
    worktreeId: string,
    filePath: string,
  ): Promise<{ absolutePath: string; relativePath: string | null } | null> {
    if (path.isAbsolute(filePath)) {
      return { absolutePath: filePath, relativePath: null };
    }
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    return { absolutePath: resolvePathUnderRoot(worktreePath, filePath), relativePath: filePath };
  }

  // Files のツリーに出ているディレクトリの監視。変わったら onChange を呼ぶ。返す関数でやめる。
  watchDirectory(rootPath: string, relativePath: string, onChange: () => void): () => void {
    assertAbsoluteTreeRoot(rootPath);
    return this.fileTreeWatcher.watch(rootPath, relativePath, onChange);
  }

  stopWatching(): void {
    this.fileTreeWatcher.stop();
  }
}
