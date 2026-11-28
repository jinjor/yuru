import type { GitDiffScope } from "../../../shared/changes.js";
import type { Result } from "../../../shared/ipc.js";
import type { GitReviewState, WorktreeGitState } from "../../../shared/review.js";
import { getHeadSha, getPathStates } from "../changes/index.js";
import { resolveWorktreeRoot } from "../worktrees/index.js";
import {
  getReviewState as loadReviewState,
  setFileReviewed as saveFileReviewed,
} from "./review-state.js";
import { ok, toAppError, type Errors } from "../errors/index.js";

interface ReviewDependencies {
  // Reviewed の記録が変わったことを、表示している側に知らせる。
  reviewChanged(): void;
}

// Changes とレビューの表示に要る git の状態と、ファイルごとの Reviewed の記録。
export class Review {
  private readonly dependencies: ReviewDependencies;
  private readonly errors: Errors;

  constructor(dependencies: ReviewDependencies, features: { errors: Errors }) {
    this.dependencies = dependencies;
    this.errors = features.errors;
  }

  async setFileReviewed(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | undefined,
    reviewed: boolean,
  ): Promise<Result<void>> {
    const result = await this.saveFileReviewed(worktreeId, filePath, scope, reviewed);
    this.dependencies.reviewChanged();
    return result;
  }

  // Changes とレビューの表示に要る状態をまとめて読む。読めなかった部分は空として返す。
  async loadGitState(worktreeId: string): Promise<WorktreeGitState> {
    const [pathStates, reviewState, headSha] = await Promise.all([
      getPathStates(worktreeId, this.errors),
      this.getReviewState(worktreeId),
      getHeadSha(worktreeId),
    ]);
    return {
      pathStates: pathStates.ok ? pathStates.data : [],
      reviewState: reviewState.ok ? reviewState.data : null,
      headSha: headSha.ok ? headSha.data : null,
    };
  }

  private async saveFileReviewed(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | undefined,
    reviewed: boolean,
  ): Promise<Result<void>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return this.errors.failAndReport({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    try {
      return ok(await saveFileReviewed(worktreePath, filePath, scope, reviewed));
    } catch (error) {
      return this.errors.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  private async getReviewState(worktreeId: string): Promise<Result<GitReviewState | null>> {
    const worktreePath = await resolveWorktreeRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      return ok(await loadReviewState(worktreePath));
    } catch (error) {
      return this.errors.failAndReport(toAppError(error, { command: "git" }));
    }
  }
}
