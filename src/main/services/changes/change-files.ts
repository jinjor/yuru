import type { GitFileStatus, GitPathState } from "../../../shared/changes.js";

// Changes の Conflicted・Staged・Unstaged の段に並べるファイルと、変更のあるパス一覧。
// conflicted な path は indexStatus / worktreeStatus が空なので、Staged・Unstaged には入らない。
export function buildChangeFiles(pathStates: readonly GitPathState[]): {
  changedPaths: string[];
  conflictedFiles: GitFileStatus[];
  stagedFiles: GitFileStatus[];
  unstagedFiles: GitFileStatus[];
} {
  const visible = pathStates.filter((entry) => !entry.ignored);
  return {
    changedPaths: visible
      .filter((entry) => entry.conflicted || entry.indexStatus || entry.worktreeStatus)
      .map((entry) => entry.path),
    conflictedFiles: visible
      .filter((entry) => entry.conflicted)
      .map((entry) => ({ path: entry.path, status: "!", lineStat: entry.conflictLineStat })),
    stagedFiles: visible
      .filter((entry) => entry.indexStatus)
      .map((entry) => ({
        path: entry.path,
        status: entry.indexStatus,
        lineStat: entry.stagedLineStat,
      })),
    unstagedFiles: visible
      .filter((entry) => entry.worktreeStatus)
      .map((entry) => ({
        path: entry.path,
        status: entry.worktreeStatus,
        lineStat: entry.unstagedLineStat,
      })),
  };
}
