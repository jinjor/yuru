import type { GitFileStatus, GitLineStat } from "../../../../shared/changes";

interface ChangeFileStatus extends GitFileStatus {
  reviewed?: boolean;
}

export interface ChangeSection {
  key: "conflicted" | "committed" | "staged" | "unstaged";
  label: "Conflicted" | "Committed" | "Staged" | "Unstaged";
  files: readonly ChangeFileStatus[];
  totalLineStat: GitLineStat;
}

function sumLineStats(files: readonly ChangeFileStatus[]): GitLineStat {
  let added = 0;
  let deleted = 0;
  for (const file of files) {
    added += file.lineStat?.added ?? 0;
    deleted += file.lineStat?.deleted ?? 0;
  }
  return { added, deleted };
}

export function buildChangeSections({
  conflictedFiles,
  committedFiles,
  stagedFiles,
  unstagedFiles,
}: {
  conflictedFiles: readonly ChangeFileStatus[];
  committedFiles: readonly ChangeFileStatus[];
  stagedFiles: readonly ChangeFileStatus[];
  unstagedFiles: readonly ChangeFileStatus[];
}): ChangeSection[] {
  const sections: ChangeSection[] = [];

  if (conflictedFiles.length > 0) {
    sections.push({
      key: "conflicted",
      label: "Conflicted",
      files: conflictedFiles,
      totalLineStat: sumLineStats(conflictedFiles),
    });
  }

  if (committedFiles.length > 0) {
    sections.push({
      key: "committed",
      label: "Committed",
      files: committedFiles,
      totalLineStat: sumLineStats(committedFiles),
    });
  }

  if (stagedFiles.length > 0) {
    sections.push({
      key: "staged",
      label: "Staged",
      files: stagedFiles,
      totalLineStat: sumLineStats(stagedFiles),
    });
  }

  if (unstagedFiles.length > 0) {
    sections.push({
      key: "unstaged",
      label: "Unstaged",
      files: unstagedFiles,
      totalLineStat: sumLineStats(unstagedFiles),
    });
  }

  return sections;
}
