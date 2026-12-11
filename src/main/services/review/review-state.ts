import fs from "fs";
import path from "path";
import type { GitDiffScope } from "../../../shared/changes.js";
import type { GitWorkingReviewCheck, WorktreeReviewState } from "../../../shared/review.js";
import { exec } from "../../infra/exec.js";
import { isErrnoException } from "../../infra/errno.js";
import { loadDiffBuffers, loadRawDiff, type GitRawDiffLayer } from "../../infra/git/diff.js";
import { resolveGitReviewBase } from "../../infra/git/repo.js";
import type { ChangesSnapshot } from "../changes/index.js";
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
  const committedReviewedPaths = snapshot.committedEntries.flatMap((entry) => {
    const { baseOid, approvedOid } = committedOids(entry);
    return isReviewed(reviews.get(entry.path), baseOid, approvedOid) ? [entry.path] : [];
  });

  const workingPaths = snapshot.pathStates.filter(
    (entry) =>
      !entry.ignored && !entry.conflicted && Boolean(entry.indexStatus || entry.worktreeStatus),
  );
  if (workingPaths.length === 0) {
    return {
      committedReviewedPaths,
      workingChecks: [],
    };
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
        async (entry) => [entry.path, await worktreeBlobOid(cwd, entry.path)] as const,
      ),
    ),
  );

  const workingChecks: GitWorkingReviewCheck[] = workingPaths.map((entry) => {
    const record = reviews.get(entry.path);
    const indexOid = indexOids.get(entry.path) ?? MISSING_BLOB_OID;
    const worktreeOid = worktreeOids.get(entry.path) ?? MISSING_BLOB_OID;
    const stagedBaseOid = baseOidForLayer(entry.path, indexOid, indexDiffByPath, false);
    const unstagedBaseOid = baseOidForLayer(
      entry.path,
      worktreeOid,
      worktreeDiffByPath,
      entry.worktreeStatus === "??",
    );
    return {
      path: entry.path,
      stagedReviewed: isReviewed(record, stagedBaseOid, indexOid),
      unstagedReviewed: isReviewed(record, unstagedBaseOid, worktreeOid),
    };
  });

  return {
    committedReviewedPaths,
    workingChecks,
  };
}

function layerForScope(scope: GitDiffScope | undefined): GitRawDiffLayer {
  return scope === "base" ? "head" : scope === "staged" ? "index" : "worktree";
}

// diff を表示するのと同じ手順で両側の内容を読み、「fork 元からこの内容まで見た」を組み立てる。
async function currentFileReview(
  cwd: string,
  filePath: string,
  scope: GitDiffScope | undefined,
): Promise<FileReviewRecord | null> {
  const base = await resolveGitReviewBase(cwd);
  if (!base) {
    return null;
  }

  const layer = layerForScope(scope);
  const [{ originalBuffer, currentBuffer }, rawDiff] = await Promise.all([
    loadDiffBuffers(cwd, filePath, scope, base),
    loadRawDiff(cwd, base.mergeBase, layer),
  ]);
  const approvedOid = blobOid(currentBuffer);
  return {
    baseOid: baseOidForLayer(
      filePath,
      approvedOid,
      rawEntryMap(rawDiff),
      layer === "worktree" && originalBuffer === null && currentBuffer !== null,
    ),
    approvedOid,
  };
}

export async function setFileReviewed(
  cwd: string,
  filePath: string,
  scope: GitDiffScope | undefined,
  reviewed: boolean,
): Promise<void> {
  if (!reviewed) {
    setFileReview(cwd, filePath, null);
    return;
  }

  const record = await currentFileReview(cwd, filePath, scope);
  if (!record) {
    throw new Error("Base branch is unknown.");
  }
  setFileReview(cwd, filePath, record);
}
