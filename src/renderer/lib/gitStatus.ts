import type { GitFileStatus, GitPathState } from "../../shared/changes";

function statusPriority(status: string): number {
  switch (status) {
    case "!":
      return 4;
    case "A":
    case "R":
    case "??":
      return 3;
    case "M":
      return 2;
    case "D":
      return 1;
    default:
      return 0;
  }
}

export function statusColor(status: string): string {
  switch (status) {
    case "M":
      return "#e2c08d";
    case "A":
    case "R":
    case "??":
      return "#73c991";
    case "D":
      return "#c74e39";
    case "!":
      return "#f08f86";
    default:
      return "#888";
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case "??":
      return "U";
    default:
      return status;
  }
}

// ファイルツリーで色分けする変更の種類。色分けしない状態なら null。
export type TreeStatus = "modified" | "added" | "conflicted";

export function treeStatus(status?: string): TreeStatus | null {
  switch (status) {
    case "M":
      return "modified";
    case "A":
    case "R":
    case "??":
      return "added";
    case "!":
      return "conflicted";
    default:
      return null;
  }
}

function statusForTree(entry: GitPathState): string {
  if (entry.conflicted) {
    return "!";
  }
  if (!entry.indexStatus) {
    return entry.worktreeStatus;
  }
  if (!entry.worktreeStatus) {
    return entry.indexStatus;
  }
  if (entry.worktreeStatus === "D") {
    return "D";
  }

  return statusPriority(entry.indexStatus) >= statusPriority(entry.worktreeStatus)
    ? entry.indexStatus
    : entry.worktreeStatus;
}

export function buildChangedFiles(pathStates: readonly GitPathState[]): GitFileStatus[] {
  return pathStates
    .filter(
      (entry) => !entry.ignored && (entry.conflicted || entry.indexStatus || entry.worktreeStatus),
    )
    .map((entry) => ({
      path: entry.path,
      status: statusForTree(entry),
    }));
}

export function buildConflictedFiles(pathStates: readonly GitPathState[]): GitFileStatus[] {
  return pathStates
    .filter((entry) => entry.conflicted)
    .map((entry) => ({
      path: entry.path,
      status: "!",
      lineStat: entry.conflictLineStat,
    }));
}

export function buildStagedFiles(pathStates: readonly GitPathState[]): GitFileStatus[] {
  return pathStates
    .filter((entry) => !entry.ignored && entry.indexStatus)
    .map((entry) => ({
      path: entry.path,
      status: entry.indexStatus,
      lineStat: entry.stagedLineStat,
    }));
}

export function buildUnstagedFiles(pathStates: readonly GitPathState[]): GitFileStatus[] {
  return pathStates
    .filter((entry) => !entry.ignored && entry.worktreeStatus)
    .map((entry) => ({
      path: entry.path,
      status: entry.worktreeStatus,
      lineStat: entry.unstagedLineStat,
    }));
}

export function buildTreeStatusMap(pathStates: readonly GitPathState[]): Map<string, string> {
  const statuses = new Map<string, string>();

  for (const entry of pathStates) {
    const status = entry.ignored ? "" : statusForTree(entry);
    if (!status) {
      continue;
    }

    const segments = entry.path.split("/");
    for (let i = 1; i <= segments.length; i++) {
      const nextPath = segments.slice(0, i).join("/");
      const existing = statuses.get(nextPath);
      if (!existing || statusPriority(status) > statusPriority(existing)) {
        statuses.set(nextPath, status);
      }
    }
  }

  return statuses;
}

export function buildIgnoredPathSet(pathStates: readonly GitPathState[]): Set<string> {
  return new Set(pathStates.filter((entry) => entry.ignored).map((entry) => entry.path));
}

export function isIgnoredPath(path: string, ignoredPaths: ReadonlySet<string>): boolean {
  let currentPath = path;
  while (currentPath) {
    if (ignoredPaths.has(currentPath)) {
      return true;
    }
    const separatorIndex = currentPath.lastIndexOf("/");
    if (separatorIndex === -1) {
      break;
    }
    currentPath = currentPath.slice(0, separatorIndex);
  }
  return false;
}
