import type { GitLineStat, GitPathState } from "../../../shared/changes.js";
import { loadDiffNumstat } from "../../infra/git/diff.js";
import { getHeadSha } from "../../infra/git/repo.js";
import { readGitStatus } from "../../infra/git/status.js";
import { getUntrackedLineStats } from "./untracked-line-stats.js";

// Changes の表示に要る各パスの状態と、層ごと・コンフリクト時の行増減を組み立てる。
export async function loadGitPathStates(cwd: string): Promise<GitPathState[]> {
  const [entries, stagedStats, unstagedStats] = await Promise.all([
    readGitStatus(cwd),
    loadDiffNumstat(cwd, ["--cached"]),
    loadDiffNumstat(cwd),
  ]);

  const untrackedPaths = entries
    .filter((entry) => entry.worktreeStatus === "??")
    .map((entry) => entry.path);
  const conflictedPaths = entries.filter((entry) => entry.conflicted).map((entry) => entry.path);
  const [untrackedStats, conflictStats] = await Promise.all([
    getUntrackedLineStats(cwd, untrackedPaths),
    conflictedPaths.length > 0
      ? loadHeadWorktreeLineStats(cwd, conflictedPaths)
      : new Map<string, GitLineStat>(),
  ]);

  return entries.map((entry) => {
    const state: GitPathState = { ...entry };
    if (entry.conflicted) {
      const conflictLineStat = conflictStats.get(entry.path);
      if (conflictLineStat) {
        state.conflictLineStat = conflictLineStat;
      }
      return state;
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

// conflict 中のファイル向けに、HEAD ↔ 作業ツリーの行数を取得する。
async function loadHeadWorktreeLineStats(
  cwd: string,
  paths: string[],
): Promise<Map<string, GitLineStat>> {
  if (!(await getHeadSha(cwd))) {
    return getUntrackedLineStats(cwd, paths);
  }
  return loadDiffNumstat(cwd, ["HEAD"]);
}
