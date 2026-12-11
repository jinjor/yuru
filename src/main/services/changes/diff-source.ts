import type { GitDiffScope } from "../../../shared/changes.js";
import {
  isGitPathChanged,
  readDiffSource,
  resolveDiffOriginalPath,
  type DiffSource,
} from "../../infra/git/diff.js";
import { resolveGitBaseBranch, type GitBaseBranch } from "./base.js";

export interface DiffSources {
  // null はその側にファイルが無いこと。
  original: DiffSource | null;
  current: DiffSource | null;
}

export interface DiffBuffers {
  originalBuffer: Buffer | null;
  currentBuffer: Buffer | null;
}

// 表示側 (右側) の場所。元側と違い scope だけで決まるので、git に問い合わせない。
function resolveCurrentDiffSource(filePath: string, scope: GitDiffScope | undefined): DiffSource {
  if (scope === "base") {
    return { kind: "blob", rev: "HEAD", path: filePath };
  }
  if (scope === "staged") {
    return { kind: "index", path: filePath };
  }
  return { kind: "worktree", path: filePath };
}

// rename 元まで遡った元側の path を、blob の場所として返す。HEAD が無ければ元側は存在しない。
async function resolveOriginalBlob(
  cwd: string,
  filePath: string,
  rangeArgs: readonly string[],
  originalRef: string,
): Promise<DiffSource | null> {
  const originalPath = await resolveDiffOriginalPath(cwd, filePath, rangeArgs);
  return originalPath ? { kind: "blob", rev: originalRef, path: originalPath } : null;
}

function sameDiffSource(a: DiffSource | null, b: DiffSource | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  if (a.kind === "blob") {
    return b.kind === "blob" && a.rev === b.rev && a.path === b.path;
  }
  return a.kind === b.kind && a.path === b.path;
}

// scope なし: HEAD ↔ 作業ツリー (staged + unstaged の合算)
// base: merge-base ↔ HEAD / staged: HEAD ↔ index / unstaged: index ↔ 作業ツリー
export async function resolveDiffSources(
  cwd: string,
  filePath: string,
  scope: GitDiffScope | undefined,
  baseBranch?: GitBaseBranch | null,
): Promise<DiffSources> {
  const current = resolveCurrentDiffSource(filePath, scope);

  if (scope === "base") {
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

  if (scope === "staged") {
    return {
      original: await resolveOriginalBlob(cwd, filePath, ["--cached"], "HEAD"),
      current,
    };
  }

  if (scope === "unstaged") {
    return {
      original: { kind: "index", path: filePath },
      current,
    };
  }

  if (!(await isGitPathChanged(cwd, filePath))) {
    return { original: current, current };
  }
  return {
    original: await resolveOriginalBlob(cwd, filePath, ["HEAD"], "HEAD"),
    current,
  };
}

export async function readDiffBuffers(cwd: string, sources: DiffSources): Promise<DiffBuffers> {
  // 両側が同じ場所 (変更なし) なら 1 回だけ読む。
  if (sameDiffSource(sources.original, sources.current)) {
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
  scope: GitDiffScope | undefined,
): Promise<Buffer | null> {
  return readDiffSource(cwd, resolveCurrentDiffSource(filePath, scope));
}
