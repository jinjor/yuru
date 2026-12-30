import fs from "fs";
import path from "path";
import type { GitDiffScope, GitFileStatus, WorktreeGitState } from "../../../shared/changes.js";
import type { FileReviewState, WorktreeReviewState } from "../../../shared/review.js";
import { exec } from "../../infra/exec.js";
import { isErrnoException } from "../../infra/errno.js";
import { loadRawDiff, type GitRawDiffLayer, type RawDiffEntry } from "../../infra/git/diff.js";
import { isPathWithin } from "../../infra/path.js";
import type { ChangesSnapshot, DiffBuffers } from "../changes/index.js";
import {
  resolveLayerBaseOid,
  computeBlobOid,
  getCommittedOids,
  MISSING_BLOB_OID,
  indexRawEntriesByPath,
} from "./fingerprint.js";
import { loadFileReviews, setFileReviews, type FileReviewRecord } from "./store.js";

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

async function computeWorktreeBlobOid(cwd: string, filePath: string): Promise<string> {
  let content: Buffer;
  try {
    content = await fs.promises.readFile(path.join(cwd, filePath));
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return MISSING_BLOB_OID;
    }
    if (isErrnoException(error) && error.code === "EISDIR") {
      return MISSING_BLOB_OID;
    }
    throw error;
  }
  return computeBlobOid(content);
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
  const committed = snapshot.committedEntries.flatMap((entry) => {
    const { baseOid, approvedOid } = getCommittedOids(entry);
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
    return { committed, staged: [], unstaged: [] };
  }

  const [indexEntries, worktreeEntries, indexOutput] = await Promise.all([
    loadRawDiff(cwd, snapshot.base.mergeBase, "index"),
    loadRawDiff(cwd, snapshot.base.mergeBase, "worktree"),
    exec("git", ["ls-files", "-s", "-z"], cwd),
  ]);

  const indexOids = parseIndexOids(indexOutput);
  const indexDiffByPath = indexRawEntriesByPath(indexEntries);
  const worktreeDiffByPath = indexRawEntriesByPath(worktreeEntries);
  const worktreeOids = new Map(
    await Promise.all(
      workingPaths.map(
        async (filePath) => [filePath, await computeWorktreeBlobOid(cwd, filePath)] as const,
      ),
    ),
  );

  const staged: string[] = [];
  const unstaged: string[] = [];
  for (const filePath of workingPaths) {
    const record = reviews.get(filePath);
    const indexOid = indexOids.get(filePath) ?? MISSING_BLOB_OID;
    const worktreeOid = worktreeOids.get(filePath) ?? MISSING_BLOB_OID;
    const stagedBaseOid = resolveLayerBaseOid(filePath, indexOid, indexDiffByPath, false);
    const unstagedBaseOid = resolveLayerBaseOid(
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
  return { committed, staged, unstaged };
}

const ALL_REVIEW_SCOPES: readonly GitDiffScope[] = ["unstaged", "staged", "committed"];

export type UnreviewableReason = "conflicted" | "no-changes";

function getScopeFiles(gitState: WorktreeGitState, scope: GitDiffScope): readonly GitFileStatus[] {
  if (scope === "committed") {
    return gitState.committedChanges?.kind === "ready" ? gitState.committedChanges.files : [];
  }
  return scope === "staged" ? gitState.stagedFiles : gitState.unstagedFiles;
}

function resolveFileScope(
  gitState: WorktreeGitState,
  filePath: string,
  scopes: readonly GitDiffScope[],
):
  | { ok: true; scope: GitDiffScope; file: GitFileStatus }
  | { ok: false; reason: UnreviewableReason } {
  if (gitState.conflictedFiles.some((file) => file.path === filePath)) {
    return { ok: false, reason: "conflicted" };
  }
  for (const scope of scopes) {
    const file = getScopeFiles(gitState, scope).find((entry) => entry.path === filePath);
    if (file) {
      return { ok: true, scope, file };
    }
  }
  return { ok: false, reason: "no-changes" };
}

export function buildFileReviewState(
  gitState: WorktreeGitState,
  reviewState: WorktreeReviewState | null,
  filePath: string,
  scope: GitDiffScope,
): FileReviewState {
  const baseBranch =
    scope === "committed" && gitState.committedChanges?.kind === "ready"
      ? gitState.committedChanges.baseBranch
      : undefined;
  const file = getScopeFiles(gitState, scope).find((entry) => entry.path === filePath);
  return {
    ...(baseBranch ? { baseBranch } : {}),
    lineStat: file?.lineStat,
    reviewable: file !== undefined,
    reviewed: reviewState?.[scope].includes(filePath) ?? null,
  };
}

export function getScopeLayer(scope: GitDiffScope): GitRawDiffLayer {
  return scope === "committed" ? "head" : scope === "staged" ? "index" : "worktree";
}

interface FileReviewRecordInput {
  filePath: string;
  layer: GitRawDiffLayer;
  buffers: DiffBuffers;
}

export function saveFileReviewRecords(
  cwd: string,
  entries: readonly FileReviewRecordInput[],
  rawDiffByLayer: ReadonlyMap<GitRawDiffLayer, readonly RawDiffEntry[]>,
): void {
  const diffMaps = new Map(
    [...rawDiffByLayer].map(([layer, diff]) => [layer, indexRawEntriesByPath(diff)]),
  );
  const updates = new Map<string, FileReviewRecord>();
  for (const { filePath, layer, buffers } of entries) {
    const { originalBuffer, currentBuffer } = buffers;
    const approvedOid = computeBlobOid(currentBuffer);
    const diffByPath = diffMaps.get(layer) ?? new Map<string, RawDiffEntry>();
    updates.set(filePath, {
      baseOid: resolveLayerBaseOid(
        filePath,
        approvedOid,
        diffByPath,
        layer === "worktree" && originalBuffer === null && currentBuffer !== null,
      ),
      approvedOid,
    });
  }
  setFileReviews(cwd, updates);
}

export function normalizeWorktreeFilePaths(
  worktreePath: string,
  rawPaths: readonly string[],
): { ok: true; paths: string[] } | { ok: false; outsidePath: string } {
  const root = path.resolve(worktreePath);
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const rawPath of rawPaths) {
    const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath);
    if (resolved === root || !isPathWithin(root, resolved)) {
      return { ok: false, outsidePath: rawPath };
    }
    const relative = path.relative(root, resolved);
    const posixPath = path.sep === "/" ? relative : relative.replaceAll(path.sep, "/");
    if (!seen.has(posixPath)) {
      seen.add(posixPath);
      normalized.push(posixPath);
    }
  }

  return { ok: true, paths: normalized };
}

interface ResolvedReviewTarget {
  filePath: string;
  scope: GitDiffScope;
}

interface UnreviewableFile {
  filePath: string;
  reason: UnreviewableReason;
}

export function resolveReviewTargets(
  gitState: WorktreeGitState,
  filePaths: readonly string[],
  scopes: readonly GitDiffScope[] = ALL_REVIEW_SCOPES,
): { ok: true; targets: ResolvedReviewTarget[] } | { ok: false; unreviewable: UnreviewableFile[] } {
  const targets: ResolvedReviewTarget[] = [];
  const unreviewable: UnreviewableFile[] = [];
  for (const filePath of filePaths) {
    const resolved = resolveFileScope(gitState, filePath, scopes);
    if (resolved.ok) {
      targets.push({ filePath, scope: resolved.scope });
    } else {
      unreviewable.push({ filePath, reason: resolved.reason });
    }
  }
  return unreviewable.length > 0 ? { ok: false, unreviewable } : { ok: true, targets };
}
