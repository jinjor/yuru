import type { GitDiffScope } from "../../../shared/changes.js";
import type { FileReviewState, WorktreeReviewState } from "../../../shared/review.js";
import { loadRawDiff } from "../../infra/git/diff.js";
import type { Changes, ChangesSnapshot } from "../changes/index.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  computeReviewState,
  layerForScope,
  saveFileReviewRecord,
  toFileReviewState,
} from "./review-state.js";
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
  // worktree ごとに、最後に計算したスナップショットの Reviewed 状態。review:state と
  // review:file が同じスナップショットで git を二度走らせないよう使い回す。
  private readonly reviewStates = new Map<
    string,
    { snapshot: ChangesSnapshot; state: Promise<WorktreeReviewState | null> }
  >();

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
      onRemoved: (worktreeId, worktreePath) => {
        this.reviewStates.delete(worktreeId);
        removeFileReviews(worktreePath);
      },
    });
  }

  async getReviewState(worktreeId: string): Promise<WorktreeReviewState | null> {
    const snapshot = await this.changes.getSnapshot(worktreeId);
    return snapshot ? this.computeReviewStateOnce(worktreeId, snapshot) : null;
  }

  async getFileReviewState(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | null,
  ): Promise<FileReviewState | null> {
    const snapshot = await this.changes.getSnapshot(worktreeId);
    if (!snapshot) {
      return null;
    }
    const reviewState = await this.computeReviewStateOnce(worktreeId, snapshot);
    return toFileReviewState(snapshot.gitState, reviewState, filePath, scope);
  }

  async setFileReviewed(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | undefined,
    reviewed: boolean,
  ): Promise<void> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      throw new Error("Selected worktree is no longer available.");
    }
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
    this.reviewStates.delete(worktreeId);
    await this.events.reviewStateChanged(worktreeId);
  }

  private computeReviewStateOnce(
    worktreeId: string,
    snapshot: ChangesSnapshot,
  ): Promise<WorktreeReviewState | null> {
    const cached = this.reviewStates.get(worktreeId);
    if (cached?.snapshot === snapshot) {
      return cached.state;
    }
    const state = computeReviewState(snapshot).catch((error: unknown) => {
      this.errors.recordAppError(this.errors.toAppError(error, { command: "git" }));
      return null;
    });
    this.reviewStates.set(worktreeId, { snapshot, state });
    return state;
  }
}
