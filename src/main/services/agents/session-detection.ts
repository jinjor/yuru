import fs from "fs";
import path from "path";
import type { AgentId } from "../../../shared/agents.js";
import { isPathWithin } from "../../infra/path.js";

export interface WorktreeSessionHint {
  provider: AgentId;
  agentSessionId: string;
  // 探すときに渡された worktree の path のどれか。渡された文字列のまま返す。
  worktreePath: string;
  worktreeRank: number;
}

// Some providers realpath-resolve the working directory before recording it
// (e.g. /tmp becomes /private/tmp on macOS) while Yuru's worktree paths are not
// necessarily resolved, so cwd comparisons need both sides normalized.
export function normalizeRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

// Callers that scan many recorded sessions against the same worktree list
// normalize the worktree paths once and hand down the normalized → original
// map, instead of paying a realpathSync per session row per worktree.
export function normalizeWorktreePaths(
  worktreePaths: readonly string[],
): ReadonlyMap<string, string> {
  return new Map(
    worktreePaths.map((worktreePath) => [normalizeRealPath(worktreePath), worktreePath]),
  );
}

export function resolveContainingWorktreePath(
  cwd: string,
  worktreePaths: readonly string[],
): string | null {
  const matches = worktreePaths
    .map((worktreePath) => ({
      original: worktreePath,
      resolved: path.resolve(worktreePath),
    }))
    .filter((worktree) => isPathWithin(worktree.resolved, cwd))
    .sort((a, b) => b.resolved.length - a.resolved.length);

  return matches[0]?.original ?? null;
}

export function resolveMentionedWorktreePaths(
  content: string,
  worktreePaths: readonly string[],
): string[] {
  return worktreePaths
    .map((worktreePath) => ({
      original: worktreePath,
      resolved: path.resolve(worktreePath),
    }))
    .sort((a, b) => b.resolved.length - a.resolved.length)
    .flatMap((worktree) => (hasPathMention(content, worktree.resolved) ? [worktree.original] : []));
}

function hasPathMention(content: string, resolvedPath: string): boolean {
  let index = content.indexOf(resolvedPath);
  while (index !== -1) {
    const before = content[index - 1];
    const after = content[index + resolvedPath.length];
    if (isPathMentionStartBoundary(before) && isPathMentionEndBoundary(after)) {
      return true;
    }
    index = content.indexOf(resolvedPath, index + 1);
  }
  return false;
}

function isPathMentionStartBoundary(char: string | undefined): boolean {
  return char === undefined || !isPathSegmentChar(char);
}

function isPathMentionEndBoundary(char: string | undefined): boolean {
  return char === undefined || char === path.sep || !isPathSegmentChar(char);
}

function isPathSegmentChar(char: string): boolean {
  return /[A-Za-z0-9._-]/.test(char);
}
