import type { GitCommittedChanges, GitFileStatus } from "../../../shared/changes.js";
import { loadDiffNumstat, loadRawDiff, type RawDiffEntry } from "../../infra/git/diff.js";
import { resolveGitBaseBranch, type GitBaseBranch } from "./base.js";

export interface LoadedCommittedChanges {
  base: GitBaseBranch | null;
  entries: RawDiffEntry[];
  committedChanges: GitCommittedChanges;
}

export async function loadCommittedChanges(cwd: string): Promise<LoadedCommittedChanges> {
  const base = await resolveGitBaseBranch(cwd);
  if (!base) {
    return {
      base: null,
      entries: [],
      committedChanges: { kind: "no-base" },
    };
  }

  const [entries, committedStats] = await Promise.all([
    loadRawDiff(cwd, base.mergeBase, "head"),
    loadDiffNumstat(cwd, ["--find-renames", base.mergeBase, "HEAD"]),
  ]);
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
