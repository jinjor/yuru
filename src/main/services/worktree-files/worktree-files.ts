import path from "path";
import type {
  FileTreeNode,
  ResolvedPathLink,
  ResolvedWorktreePathLink,
} from "../../../shared/worktree-files.js";
import { isErrnoException } from "../../infra/errno.js";
import { popupMenu } from "../../infra/electron/menu.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  listAllFiles,
  listDirectory,
  resolvePathLinkAcrossWorktrees,
  writeFile,
  type WorktreeRoot,
} from "./file-io.js";
import { pathMenuItems } from "./path-menu.js";
import { addRecentFile, loadRecentFiles } from "./recent-files.js";
import { watchTreeDirectory } from "./tree-watcher.js";
import { resolvePathUnderRoot } from "./utils.js";

// Files のツリーの根は renderer から来る。相対パスだと main の cwd 基準で解決されてしまうので拒否する。
function assertAbsoluteTreeRoot(rootPath: string): void {
  if (!path.isAbsolute(rootPath)) {
    throw new Error("File tree root must be an absolute path");
  }
}

// worktree のファイルの一覧・読み書き・監視と、最近開いたファイル。
export class WorktreeFiles {
  private readonly errors: Errors;
  private readonly worktrees: Worktrees;

  constructor(services: { errors: Errors; worktrees: Worktrees }) {
    this.errors = services.errors;
    this.worktrees = services.worktrees;
  }

  async listDirectory(rootPath: string, relativePath: string): Promise<FileTreeNode[] | null> {
    assertAbsoluteTreeRoot(rootPath);
    return await listDirectory(rootPath, relativePath);
  }

  async listAll(worktreeId: string): Promise<string[]> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return [];
    }
    return await listAllFiles(worktreePath);
  }

  listRecent(worktreeId: string): string[] {
    const repo = this.worktrees.findWorktreeRepo(worktreeId);
    if (!repo) {
      return [];
    }
    return loadRecentFiles(repo.repoPath);
  }

  recordRecent(worktreeId: string, filePath: string): void {
    // 履歴は repo 単位で、worktree をまたいで同じ相対パスを指す。worktree の外を指す
    // 絶対パス (ターミナルのリンクから開いた場合) は他の worktree で開き直せないので残さない。
    if (path.isAbsolute(filePath)) {
      return;
    }
    const repo = this.worktrees.findWorktreeRepo(worktreeId);
    if (!repo) {
      return;
    }
    addRecentFile(repo.repoPath, filePath);
  }

  async writeFile(worktreeId: string, filePath: string, content: string): Promise<void> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return;
    }
    try {
      await writeFile(worktreePath, filePath, content);
    } catch (error) {
      // 編集中に削除された等で対象が無いのは想定内の競合。error center に出さず静かに終える。
      if (isErrnoException(error) && error.code === "ENOENT") {
        return;
      }
      throw error;
    }
  }

  async resolvePathLink(worktreeId: string, rawPath: string): Promise<ResolvedPathLink | null> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return null;
    }
    const [resolved] = await resolvePathLinkAcrossWorktrees(
      [{ worktreeId, worktreePath }],
      rawPath,
    );
    return resolved ? { kind: resolved.kind, path: resolved.path } : null;
  }

  async resolvePathLinkAcrossWorktrees(
    worktreeIds: readonly string[],
    rawPath: string,
  ): Promise<ResolvedWorktreePathLink[]> {
    const roots = (
      await Promise.all(
        worktreeIds.map(async (worktreeId): Promise<WorktreeRoot | null> => {
          const worktreePath = await this.worktrees.resolveRoot(worktreeId);
          return worktreePath ? { worktreeId, worktreePath } : null;
        }),
      )
    ).filter((root) => root !== null);
    return await resolvePathLinkAcrossWorktrees(roots, rawPath);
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
    return watchTreeDirectory(rootPath, relativePath, onChange, (error) => {
      this.errors.recordAppWarning(this.errors.formatAppError(error));
    });
  }
}
