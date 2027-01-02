import path from "path";
import type { ResolvedPathLink, ResolvedWorktreePathLink } from "../../../shared/worktree-files.js";
import { isErrnoException } from "../../infra/errno.js";
import { resolvePathUnderRoot } from "../../infra/path.js";
import type { Filesystem } from "../filesystem/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  listAllFiles,
  resolvePathLinkAcrossWorktrees,
  writeFile,
  type WorktreeRoot,
} from "./file-io.js";
import { addRecentFile, loadRecentFiles } from "./recent-files.js";

export class WorktreeFiles {
  private readonly worktrees: Worktrees;
  private readonly filesystem: Filesystem;

  constructor(services: { worktrees: Worktrees; filesystem: Filesystem }) {
    this.worktrees = services.worktrees;
    this.filesystem = services.filesystem;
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
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return;
    }
    this.filesystem.showPathMenu(resolvePathUnderRoot(worktreePath, filePath), filePath);
  }
}
