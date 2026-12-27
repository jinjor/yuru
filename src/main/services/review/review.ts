import path from "node:path";
import type { GitDiffScope } from "../../../shared/changes.js";
import type { Result } from "../../../shared/result.js";
import type { FileReviewState, WorktreeReviewState } from "../../../shared/review.js";
import { loadRawDiff } from "../../infra/git/diff.js";
import { fail, ok } from "../../result.js";
import type { Changes, ChangesSnapshot } from "../changes/index.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  computeReviewState,
  layerForScope,
  normalizeWorktreeFilePaths,
  resolveReviewTargets,
  saveFileReviewRecords,
  buildFileReviewState,
  type UnreviewableReason,
} from "./review-state.js";
import { removeFileReviews, setFileReview, setFileReviews } from "./store.js";

interface ReviewEvents {
  // worktree の Reviewed 状態が変わった。読み直した値を送り終えてから解決する。
  reviewStateChanged(worktreeId: string): Promise<void>;
}

interface MarkFilesReviewedOptions {
  worktreePath: string;
  paths: string[];
  scope?: GitDiffScope;
}

interface UnmarkFilesReviewedOptions {
  worktreePath: string;
  paths: string[];
}

interface ResolvedWorktreeTarget {
  worktreeId: string;
  worktreePath: string;
  paths: string[];
  snapshot: ChangesSnapshot;
}

function formatUnreviewableFile(
  filePath: string,
  reason: UnreviewableReason,
  scope: GitDiffScope | undefined,
): string {
  if (reason === "conflicted") {
    return `"${filePath}" has merge conflicts and cannot be updated.`;
  }
  return scope === undefined
    ? `"${filePath}" has no reviewable changes.`
    : `"${filePath}" has no changes in scope "${scope}".`;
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
    scope: GitDiffScope,
  ): Promise<FileReviewState | null> {
    const snapshot = await this.changes.getSnapshot(worktreeId);
    if (!snapshot) {
      return null;
    }
    const reviewState = await this.computeReviewStateOnce(worktreeId, snapshot);
    return buildFileReviewState(snapshot.gitState, reviewState, filePath, scope);
  }

  async setFileReviewed(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope,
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
      await this.saveReviewedFiles(worktreePath, [{ filePath, scope }], base);
    }
    this.reviewStates.delete(worktreeId);
    await this.events.reviewStateChanged(worktreeId);
  }

  async markFilesReviewed(
    options: MarkFilesReviewedOptions,
  ): Promise<Result<{ paths: string[] }, { message: string }>> {
    const target = await this.resolveWorktreeTarget(options.worktreePath, options.paths);
    if (!target.ok) {
      return target;
    }
    const { worktreeId, worktreePath, paths, snapshot } = target.data;
    if (!snapshot.base) {
      return fail({ message: "Base branch is unknown." });
    }
    const resolved = resolveReviewTargets(
      snapshot.gitState,
      paths,
      options.scope ? [options.scope] : undefined,
    );
    if (!resolved.ok) {
      return fail({
        message: resolved.unreviewable
          .map(({ filePath, reason }) => formatUnreviewableFile(filePath, reason, options.scope))
          .join("\n"),
      });
    }

    await this.saveReviewedFiles(worktreePath, resolved.targets, snapshot.base);
    this.reviewStates.delete(worktreeId);
    await this.events.reviewStateChanged(worktreeId);
    return ok({ paths });
  }

  async unmarkFilesReviewed(
    options: UnmarkFilesReviewedOptions,
  ): Promise<Result<{ paths: string[] }, { message: string }>> {
    const target = await this.resolveWorktreeTarget(options.worktreePath, options.paths);
    if (!target.ok) {
      return target;
    }
    const { worktreeId, worktreePath, paths, snapshot } = target.data;
    const resolved = resolveReviewTargets(snapshot.gitState, paths);
    if (!resolved.ok) {
      return fail({
        message: resolved.unreviewable
          .map(({ filePath, reason }) => formatUnreviewableFile(filePath, reason, undefined))
          .join("\n"),
      });
    }

    setFileReviews(worktreePath, new Map(paths.map((filePath) => [filePath, null])));
    this.reviewStates.delete(worktreeId);
    await this.events.reviewStateChanged(worktreeId);
    return ok({ paths });
  }

  private async saveReviewedFiles(
    worktreePath: string,
    targets: ReadonlyArray<{ filePath: string; scope: GitDiffScope }>,
    base: NonNullable<ChangesSnapshot["base"]>,
  ): Promise<void> {
    const layers = [...new Set(targets.map((target) => layerForScope(target.scope)))];
    const [entries, rawDiffEntries] = await Promise.all([
      Promise.all(
        targets.map(async ({ filePath, scope }) => ({
          filePath,
          layer: layerForScope(scope),
          buffers: await this.changes.loadDiffBuffers(worktreePath, filePath, scope, base),
        })),
      ),
      Promise.all(
        layers.map(
          async (layer) => [layer, await loadRawDiff(worktreePath, base.mergeBase, layer)] as const,
        ),
      ),
    ]);
    saveFileReviewRecords(worktreePath, entries, new Map(rawDiffEntries));
  }

  private async resolveWorktreeTarget(
    rawWorktreePath: string,
    rawPaths: readonly string[],
  ): Promise<Result<ResolvedWorktreeTarget, { message: string }>> {
    const worktreeId = await this.worktrees.findWorktreeId(rawWorktreePath);
    const worktreePath = worktreeId ? await this.worktrees.resolveRoot(worktreeId) : null;
    if (!worktreeId || !worktreePath) {
      return fail({
        message: `"${rawWorktreePath}" is not a worktree of a repository registered in Yuru.`,
      });
    }
    const normalized = normalizeWorktreeFilePaths(worktreePath, rawPaths);
    if (!normalized.ok) {
      return fail({
        message: `"${normalized.outsidePath}" is outside the worktree "${path.resolve(worktreePath)}".`,
      });
    }
    // 直前の編集やコミットを取りこぼさないよう、最新のスナップショットを読み直してから検証する。
    await this.changes.loadGitState(worktreeId);
    const snapshot = this.changes.getCachedSnapshot(worktreeId);
    if (!snapshot) {
      return fail({ message: "Selected worktree is no longer available." });
    }
    return ok({ worktreeId, worktreePath, paths: normalized.paths, snapshot });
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
      this.errors.recordAppError(this.errors.formatAppError(error, { command: "git" }));
      return null;
    });
    this.reviewStates.set(worktreeId, { snapshot, state });
    return state;
  }
}
