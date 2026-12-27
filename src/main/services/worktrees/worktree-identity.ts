import path from "path";

export function buildWorktreeId(repoId: string, worktreePath: string): string {
  return `worktree:${repoId}:${normalizeWorktreePathKey(worktreePath)}`;
}

export function extractRepoId(worktreeId: string): string | null {
  return /^worktree:([^:]+):/.exec(worktreeId)?.[1] ?? null;
}

export function extractWorktreePath(worktreeId: string): string | null {
  return /^worktree:[^:]+:(.+)$/s.exec(worktreeId)?.[1] ?? null;
}

export function normalizeWorktreePathKey(worktreePath: string): string {
  return path.resolve(worktreePath);
}
