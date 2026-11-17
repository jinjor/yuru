import type { GitPathState } from "../../../shared/changes.js";
import type { Result } from "../../../shared/ipc.js";
import type { WorktreeGitState } from "../../../shared/review.js";
import { toAppError } from "../../errors/app-error.js";
import { recordAppWarning } from "../../errors/center.js";
import { ok } from "../../errors/result.js";
import { getHeadSha as loadHeadSha } from "../../infra/git/repo.js";
import { getGitPathStates as loadGitPathStates } from "../../infra/git/status.js";
import { getReviewState } from "../review/index.js";
import { resolveWorktreeRoot } from "../worktrees/index.js";

export async function getPathStates(worktreeId: string): Promise<Result<GitPathState[]>> {
  const worktreePath = await resolveWorktreeRoot(worktreeId);
  if (!worktreePath) {
    return ok([]);
  }
  try {
    return ok(await loadGitPathStates(worktreePath));
  } catch (error) {
    // 3 秒ポーリングで呼ばれるため、失敗は警告として記録しつつ Changes は空表示にする。
    recordAppWarning(toAppError(error, { command: "git" }));
    return ok([]);
  }
}

export async function getHeadSha(worktreeId: string): Promise<Result<string | null>> {
  const worktreePath = await resolveWorktreeRoot(worktreeId);
  if (!worktreePath) {
    return ok(null);
  }
  return ok(await loadHeadSha(worktreePath));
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
