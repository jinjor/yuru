import type {
  GitDiffScope,
  GitPathState,
  GitReviewState,
  WorktreeGitState,
} from "../../../shared/changes.js";
import type { Result } from "../../../shared/result.js";
import { getHeadSha } from "../../infra/git/repo.js";
import { getGitPathStates } from "../../infra/git/status.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  getReviewState as loadReviewState,
  setFileReviewed as saveFileReviewed,
} from "./review-state.js";
import { removeFileReviews } from "./store.js";
import { ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

interface ChangesDependencies {
  // Reviewed の記録が変わったことを、表示している側に知らせる。
  reviewChanged(): void;
}

// worktree の Changes の表示に要る git の状態と、ファイルごとの Reviewed の記録。
export class Changes {
  private readonly dependencies: ChangesDependencies;
  private readonly errors: Errors;
  private readonly worktrees: Worktrees;

  constructor(
    dependencies: ChangesDependencies,
    services: { errors: Errors; worktrees: Worktrees },
  ) {
    this.dependencies = dependencies;
    this.errors = services.errors;
    this.worktrees = services.worktrees;
    // worktree が消えたら、その worktree の Reviewed の記録を消す。
    this.worktrees.addRemovalListener({
      onRemoved: (_worktreeId, worktreePath) => {
        removeFileReviews(worktreePath);
      },
    });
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

  // Changes の表示に要る状態をまとめて読む。読めなかった部分は空として返す。
  async loadGitState(worktreeId: string): Promise<WorktreeGitState> {
    const [pathStates, reviewState, headSha] = await Promise.all([
      this.getPathStates(worktreeId),
      this.getReviewState(worktreeId),
      this.getHeadSha(worktreeId),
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
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return this.errors.failAndReport({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    try {
      return ok(await saveFileReviewed(worktreePath, filePath, scope, reviewed));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }
  }

  private async getReviewState(worktreeId: string): Promise<Result<GitReviewState | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    try {
      return ok(await loadReviewState(worktreePath));
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }
  }

  private async getPathStates(worktreeId: string): Promise<Result<GitPathState[]>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok([]);
    }
    try {
      return ok(await getGitPathStates(worktreePath));
    } catch (error) {
      // 3 秒ポーリングで呼ばれるため、失敗は警告として記録しつつ Changes は空表示にする。
      this.errors.recordAppWarning(this.errors.toAppError(error, { command: "git" }));
      return ok([]);
    }
  }

  private async getHeadSha(worktreeId: string): Promise<Result<string | null>> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return ok(null);
    }
    return ok(await getHeadSha(worktreePath));
  }
}
