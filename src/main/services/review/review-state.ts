import fs from "fs";
import path from "path";
import type { GitDiffScope, GitFileStatus, WorktreeGitState } from "../../../shared/changes.js";
import type { FileReviewState, WorktreeReviewState } from "../../../shared/review.js";
import { exec } from "../../infra/exec.js";
import { isErrnoException } from "../../infra/errno.js";
import { loadRawDiff, type GitRawDiffLayer, type RawDiffEntry } from "../../infra/git/diff.js";
import type { ChangesSnapshot, DiffBuffers } from "../changes/index.js";
import {
  baseOidForLayer,
  blobOid,
  committedOids,
  MISSING_BLOB_OID,
  rawEntryMap,
} from "./fingerprint.js";
import { loadFileReviews, setFileReview, type FileReviewRecord } from "./store.js";

function parseIndexOids(output: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const record of output.split("\0")) {
    if (!record) {
      continue;
    }
    const separator = record.indexOf("\t");
    if (separator < 0) {
      throw new Error(`Unexpected index record: ${JSON.stringify(record)}`);
    }
    const [mode, oid, stage] = record.slice(0, separator).split(" ");
    if (!mode || !oid || !stage) {
      throw new Error(`Unexpected index record: ${JSON.stringify(record)}`);
    }
    if (stage === "0") {
      result.set(record.slice(separator + 1), oid);
    }
  }
  return result;
}

async function worktreeBlobOid(cwd: string, filePath: string): Promise<string> {
  let content: Buffer;
  try {
    content = await fs.promises.readFile(path.join(cwd, filePath));
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return MISSING_BLOB_OID;
    }
    // git status は、未追跡の入れ子のリポジトリ (repo の下に作った worktree など) を
    // ディレクトリのまま挙げる。中身はこの repo の blob にならない。
    if (isErrnoException(error) && error.code === "EISDIR") {
      return MISSING_BLOB_OID;
    }
    throw error;
  }
  return blobOid(content);
}

function isReviewed(
  record: FileReviewRecord | undefined,
  baseOid: string,
  approvedOid: string,
): boolean {
  return record?.baseOid === baseOid && record.approvedOid === approvedOid;
}

export async function computeReviewState(
  snapshot: ChangesSnapshot,
): Promise<WorktreeReviewState | null> {
  if (!snapshot.base) {
    return null;
  }
  const cwd = snapshot.worktreePath;
  const reviews = loadFileReviews(cwd);
  const base = snapshot.committedEntries.flatMap((entry) => {
    const { baseOid, approvedOid } = committedOids(entry);
    return isReviewed(reviews.get(entry.path), baseOid, approvedOid) ? [entry.path] : [];
  });

  const untrackedPaths = new Set(
    snapshot.gitState.unstagedFiles.filter((file) => file.status === "??").map((file) => file.path),
  );
  const workingPaths = [
    ...new Set(
      [...snapshot.gitState.stagedFiles, ...snapshot.gitState.unstagedFiles].map(
        (file) => file.path,
      ),
    ),
  ];
  if (workingPaths.length === 0) {
    return { base, staged: [], unstaged: [] };
  }

  const [indexEntries, worktreeEntries, indexOutput] = await Promise.all([
    loadRawDiff(cwd, snapshot.base.mergeBase, "index"),
    loadRawDiff(cwd, snapshot.base.mergeBase, "worktree"),
    exec("git", ["ls-files", "-s", "-z"], cwd),
  ]);

  const indexOids = parseIndexOids(indexOutput);
  const indexDiffByPath = rawEntryMap(indexEntries);
  const worktreeDiffByPath = rawEntryMap(worktreeEntries);
  const worktreeOids = new Map(
    await Promise.all(
      workingPaths.map(
        async (filePath) => [filePath, await worktreeBlobOid(cwd, filePath)] as const,
      ),
    ),
  );

  const staged: string[] = [];
  const unstaged: string[] = [];
  for (const filePath of workingPaths) {
    const record = reviews.get(filePath);
    const indexOid = indexOids.get(filePath) ?? MISSING_BLOB_OID;
    const worktreeOid = worktreeOids.get(filePath) ?? MISSING_BLOB_OID;
    const stagedBaseOid = baseOidForLayer(filePath, indexOid, indexDiffByPath, false);
    const unstagedBaseOid = baseOidForLayer(
      filePath,
      worktreeOid,
      worktreeDiffByPath,
      untrackedPaths.has(filePath),
    );
    if (isReviewed(record, stagedBaseOid, indexOid)) {
      staged.push(filePath);
    }
    if (isReviewed(record, unstagedBaseOid, worktreeOid)) {
      unstaged.push(filePath);
    }
  }
  return { base, staged, unstaged };
}

// 1 ファイルの、その scope の差分とレビューの状態。Changes の段に並ぶ行から引く。
// scope なしは HEAD ↔ 作業ツリーの合算で、Files や Conflicted から開いたときに使う。
export function toFileReviewState(
  gitState: WorktreeGitState,
  reviewState: WorktreeReviewState | null,
  filePath: string,
  scope: GitDiffScope | null,
): FileReviewState {
  const find = (files: readonly GitFileStatus[]) => files.find((file) => file.path === filePath);
  const reviewed = reviewState?.[scope ?? "unstaged"].includes(filePath) ?? null;
  if (scope === "base") {
    const committed =
      gitState.committedChanges?.kind === "ready" ? gitState.committedChanges : null;
    const file = committed ? find(committed.files) : undefined;
    return {
      baseBranch: committed?.baseBranch,
      lineStat: file?.lineStat,
      reviewable: file !== undefined,
      reviewed,
    };
  }
  if (scope !== null) {
    const file = find(scope === "staged" ? gitState.stagedFiles : gitState.unstagedFiles);
    return { lineStat: file?.lineStat, reviewable: file !== undefined, reviewed };
  }
  // コンフリクト中のファイルは Reviewed を付けられない。
  const conflicted = find(gitState.conflictedFiles);
  if (conflicted) {
    return { lineStat: conflicted.lineStat, reviewable: false, reviewed };
  }
  const staged = find(gitState.stagedFiles);
  const unstaged = find(gitState.unstagedFiles);
  const lineStat =
    staged && unstaged
      ? gitState.pathStates.find((entry) => entry.path === filePath)?.combinedLineStat
      : (staged ?? unstaged)?.lineStat;
  return { lineStat, reviewable: staged !== undefined || unstaged !== undefined, reviewed };
}

export function layerForScope(scope: GitDiffScope | null): GitRawDiffLayer {
  return scope === "base" ? "head" : scope === "staged" ? "index" : "worktree";
}

// diff を表示するのと同じ内容から「fork 元からこの内容まで見た」を組み立てて保存する。
export function saveFileReviewRecord(
  cwd: string,
  filePath: string,
  layer: GitRawDiffLayer,
  buffers: DiffBuffers,
  rawDiff: readonly RawDiffEntry[],
): void {
  const { originalBuffer, currentBuffer } = buffers;
  const approvedOid = blobOid(currentBuffer);
  setFileReview(cwd, filePath, {
    baseOid: baseOidForLayer(
      filePath,
      approvedOid,
      rawEntryMap(rawDiff),
      layer === "worktree" && originalBuffer === null && currentBuffer !== null,
    ),
    approvedOid,
  });
}
