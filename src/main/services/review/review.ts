import type { GitDiffScope } from "../../../shared/changes.js";
import type { Result } from "../../../shared/result.js";
import type { WorktreeReviewState } from "../../../shared/review.js";
import { loadRawDiff } from "../../infra/git/diff.js";
import { ok } from "../../result.js";
import type { Changes } from "../changes/index.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { computeReviewState, layerForScope, saveFileReviewRecord } from "./review-state.js";
import { removeFileReviews, setFileReview } from "./store.js";

interface ReviewEvents {
  // worktree の Reviewed 状態が変わった。読み直した値を送り終えてから解決する。
  reviewStateChanged(worktreeId: string): Promise<void>;
}

// ファイルごとの Reviewed マーク。Changes が読んだ Git スナップショットの上に乗る外側サービス。
export class Review {
  private readonly events: ReviewEvents;
  private readonly changes: Changes;
  private readonly worktrees: Worktrees;
  private readonly errors: Errors;

  constructor(
    events: ReviewEvents,
    services: { changes: Changes; worktrees: Worktrees; errors: Errors },
  ) {
    this.events = events;
    this.changes = services.changes;
    this.worktrees = services.worktrees;
    this.errors = services.errors;

    this.changes.addSnapshotListener((worktreeId) => {
      void this.events.reviewStateChanged(worktreeId);
    });
    this.worktrees.addRemovalListener({
      onRemoved: (_worktreeId, worktreePath) => {
        removeFileReviews(worktreePath);
      },
    });
  }

  async getReviewState(worktreeId: string): Promise<WorktreeReviewState | null> {
    const snapshot = await this.changes.getSnapshot(worktreeId);
    if (!snapshot) {
      return null;
    }
    try {
      return await computeReviewState(snapshot);
    } catch (error) {
      this.errors.recordAppError(this.errors.toAppError(error, { command: "git" }));
      return null;
    }
  }

  async setFileReviewed(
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
      if (!reviewed) {
        setFileReview(worktreePath, filePath, null);
      } else {
        const base = await this.changes.resolveBaseBranch(worktreePath);
        if (!base) {
          throw new Error("Base branch is unknown.");
        }
        const layer = layerForScope(scope);
        const [buffers, rawDiff] = await Promise.all([
          this.changes.loadDiffBuffers(worktreePath, filePath, scope, base),
          loadRawDiff(worktreePath, base.mergeBase, layer),
        ]);
        saveFileReviewRecord(worktreePath, filePath, layer, buffers, rawDiff);
      }
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }
    await this.events.reviewStateChanged(worktreeId);
    return ok(undefined);
  }
}
