import type { GitChangeScope } from "../../../shared/changes.js";
import { readDiffSource, resolveDiffOriginalPath, type DiffSource } from "../../infra/git/diff.js";
import { resolveGitBaseBranch, type GitBaseBranch } from "./base.js";

export interface DiffSources {
  original: DiffSource | null;
  current: DiffSource | null;
}

export interface DiffBuffers {
  originalBuffer: Buffer | null;
  currentBuffer: Buffer | null;
}

function resolveCurrentDiffSource(filePath: string, scope: GitChangeScope | null): DiffSource {
  if (scope === "committed") {
    return { kind: "blob", rev: "HEAD", path: filePath };
  }
  if (scope === "staged") {
    return { kind: "index", path: filePath };
  }
  return { kind: "worktree", path: filePath };
}

async function resolveOriginalBlob(
  cwd: string,
  filePath: string,
  rangeArgs: readonly string[],
  originalRef: string,
): Promise<DiffSource | null> {
  const originalPath = await resolveDiffOriginalPath(cwd, filePath, rangeArgs);
  return originalPath ? { kind: "blob", rev: originalRef, path: originalPath } : null;
}

function isSameDiffSource(a: DiffSource | null, b: DiffSource | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  if (a.kind === "blob") {
    return b.kind === "blob" && a.rev === b.rev && a.path === b.path;
  }
  return a.kind === b.kind && a.path === b.path;
}

export async function resolveDiffSources(
  cwd: string,
  filePath: string,
  scope: GitChangeScope | null,
  baseBranch?: GitBaseBranch | null,
): Promise<DiffSources> {
  const current = resolveCurrentDiffSource(filePath, scope);
  switch (scope) {
    case null:
      return { original: current, current };
    case "conflicted":
      return {
        original: await resolveOriginalBlob(cwd, filePath, ["HEAD"], "HEAD"),
        current,
      };
    case "committed": {
      const resolvedBase = baseBranch === undefined ? await resolveGitBaseBranch(cwd) : baseBranch;
      if (!resolvedBase) {
        throw new Error("Base branch is unknown.");
      }
      return {
        original: await resolveOriginalBlob(
          cwd,
          filePath,
          [resolvedBase.mergeBase, "HEAD"],
          resolvedBase.mergeBase,
        ),
        current,
      };
    }
    case "staged":
      return {
        original: await resolveOriginalBlob(cwd, filePath, ["--cached"], "HEAD"),
        current,
      };
    case "unstaged":
      return { original: { kind: "index", path: filePath }, current };
  }
}

export async function readDiffBuffers(cwd: string, sources: DiffSources): Promise<DiffBuffers> {
  if (isSameDiffSource(sources.original, sources.current)) {
    const buffer = await readDiffSource(cwd, sources.current);
    return { originalBuffer: buffer, currentBuffer: buffer };
  }
  const [originalBuffer, currentBuffer] = await Promise.all([
    readDiffSource(cwd, sources.original),
    readDiffSource(cwd, sources.current),
  ]);
  return { originalBuffer, currentBuffer };
}

export async function readCurrentDiffContent(
  cwd: string,
  filePath: string,
  scope: GitChangeScope | null,
): Promise<Buffer | null> {
  return readDiffSource(cwd, resolveCurrentDiffSource(filePath, scope));
}
