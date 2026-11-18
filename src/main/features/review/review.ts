import type { GitDiffScope } from "../../../shared/changes.js";
import type { Result } from "../../../shared/ipc.js";
import type { GitReviewState, WorktreeGitState } from "../../../shared/review.js";
import { toAppError } from "../../errors/app-error.js";
import { failAndReport, ok } from "../../errors/result.js";
import { getHeadSha, getPathStates } from "../changes/index.js";
import { resolveWorktreeRoot } from "../worktrees/index.js";
import {
  getReviewState as loadReviewState,
  setFileReviewed as saveFileReviewed,
} from "./review-state.js";

export async function getReviewState(worktreeId: string): Promise<Result<GitReviewState | null>> {
  const worktreePath = await resolveWorktreeRoot(worktreeId);
  if (!worktreePath) {
    return ok(null);
  }
  try {
    return ok(await loadReviewState(worktreePath));
  } catch (error) {
    return failAndReport(toAppError(error, { command: "git" }));
  }
}

export async function setFileReviewed(
  worktreeId: string,
  filePath: string,
  scope: GitDiffScope | undefined,
  reviewed: boolean,
): Promise<Result<void>> {
  const worktreePath = await resolveWorktreeRoot(worktreeId);
  if (!worktreePath) {
    return failAndReport({
      code: "invalid_path",
      message: "Selected worktree is no longer available.",
    });
  }
  try {
    return ok(await saveFileReviewed(worktreePath, filePath, scope, reviewed));
  } catch (error) {
    return failAndReport(toAppError(error, { command: "git" }));
  }
}

// Changes とレビューの表示に要る状態をまとめて読む。読めなかった部分は空として返す。
export async function loadGitState(worktreeId: string): Promise<WorktreeGitState> {
  const [pathStates, reviewState, headSha] = await Promise.all([
    getPathStates(worktreeId),
    getReviewState(worktreeId),
    getHeadSha(worktreeId),
  ]);
  return {
    pathStates: pathStates.ok ? pathStates.data : [],
    reviewState: reviewState.ok ? reviewState.data : null,
    headSha: headSha.ok ? headSha.data : null,
  };
}
