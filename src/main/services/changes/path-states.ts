import type { GitLineStat, GitPathState } from "../../../shared/changes.js";
import { loadDiffNumstat } from "../../infra/git/diff.js";
import { getHeadSha } from "../../infra/git/repo.js";
import { readGitStatus } from "../../infra/git/status.js";
import { getUntrackedLineStats } from "./untracked-line-stats.js";

// Changes の表示に要る各パスの状態と、層ごと・合算の行増減を組み立てる。
export async function loadGitPathStates(cwd: string): Promise<GitPathState[]> {
  const [entries, stagedStats, unstagedStats] = await Promise.all([
    readGitStatus(cwd),
    loadDiffNumstat(cwd, ["--cached"]),
    loadDiffNumstat(cwd),
  ]);

  const untrackedPaths = entries
    .filter((entry) => entry.worktreeStatus === "??")
    .map((entry) => entry.path);
  const needsCombinedStats = entries.some(
    (entry) => entry.conflicted || (entry.indexStatus && entry.worktreeStatus),
  );
  const [untrackedStats, headWorktreeStats] = await Promise.all([
    getUntrackedLineStats(cwd, untrackedPaths),
    needsCombinedStats
      ? loadHeadWorktreeLineStats(
          cwd,
          entries.map((entry) => entry.path),
        )
      : new Map<string, GitLineStat>(),
  ]);

  return entries.map((entry) => {
    const state: GitPathState = { ...entry };
    if (entry.conflicted) {
      const conflictLineStat = headWorktreeStats.get(entry.path);
      if (conflictLineStat) {
        state.conflictLineStat = conflictLineStat;
      }
      return state;
    }
    if (entry.indexStatus && entry.worktreeStatus) {
      state.combinedLineStat = headWorktreeStats.get(entry.path);
    }
    const stagedLineStat = stagedStats.get(entry.path);
    if (stagedLineStat) {
      state.stagedLineStat = stagedLineStat;
    }
    const unstagedLineStat =
      entry.worktreeStatus === "??"
        ? untrackedStats.get(entry.path)
        : unstagedStats.get(entry.path);
    if (unstagedLineStat) {
      state.unstagedLineStat = unstagedLineStat;
    }
    return state;
  });
}

// conflict 中、または staged / unstaged の両方に変更がある場合は、
// scope なし diff と同じ HEAD ↔ 作業ツリーの行数を取得する。
async function loadHeadWorktreeLineStats(
  cwd: string,
  paths: string[],
): Promise<Map<string, GitLineStat>> {
  if (!(await getHeadSha(cwd))) {
    return getUntrackedLineStats(cwd, paths);
  }
  return loadDiffNumstat(cwd, ["HEAD"]);
}
