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
import { buildPathMenuItems } from "./path-menu.js";
import { addRecentFile, loadRecentFiles } from "./recent-files.js";
import { watchTreeDirectory } from "./tree-watcher.js";
import { resolvePathUnderRoot } from "./utils.js";

function assertAbsoluteTreeRoot(rootPath: string): void {
  if (!path.isAbsolute(rootPath)) {
    throw new Error("File tree root must be an absolute path");
  }
}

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

  async showPathMenu(worktreeId: string, filePath: string): Promise<void> {
    const paths = await this.resolveFilePaths(worktreeId, filePath);
    if (!paths) {
      return;
    }
    void popupMenu(buildPathMenuItems(paths.absolutePath, paths.relativePath));
  }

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

  watchDirectory(rootPath: string, relativePath: string, onChange: () => void): () => void {
    assertAbsoluteTreeRoot(rootPath);
    return watchTreeDirectory(rootPath, relativePath, onChange, (error) => {
      this.errors.recordAppWarning(this.errors.formatAppError(error));
    });
  }
}
