import type { GitCommittedChanges, GitFileStatus } from "../../../shared/changes.js";
import { exec } from "../../infra/exec.js";
import { loadRawDiff, parseNumstatZ, type RawDiffEntry } from "../../infra/git/diff.js";
import { resolveGitReviewBase, type GitReviewBase } from "../../infra/git/repo.js";

export interface LoadedCommittedChanges {
  base: GitReviewBase | null;
  entries: RawDiffEntry[];
  committedChanges: GitCommittedChanges;
}

export async function loadCommittedChanges(cwd: string): Promise<LoadedCommittedChanges> {
  const base = await resolveGitReviewBase(cwd);
  if (!base) {
    return {
      base: null,
      entries: [],
      committedChanges: { kind: "no-base" },
    };
  }

  const [entries, committedNumstat] = await Promise.all([
    loadRawDiff(cwd, base.mergeBase, "head"),
    exec("git", ["diff", "--numstat", "--find-renames", "-z", base.mergeBase, "HEAD"], cwd),
  ]);
  const committedStats = parseNumstatZ(committedNumstat);
  const files: GitFileStatus[] = entries.map((entry) => ({
    path: entry.path,
    status: entry.status[0] ?? entry.status,
    lineStat: committedStats.get(entry.path),
  }));

  return {
    base,
    entries,
    committedChanges: {
      kind: "ready",
      baseBranch: base.branch,
      files,
    },
  };
}
