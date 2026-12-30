import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, test, vi } from "vitest";
import type { GitPathState } from "../../../../src/shared/changes.ts";

vi.mock("../../../../src/main/services/changes/path-states.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../../src/main/services/changes/path-states.ts")>();
  return {
    ...original,
    loadGitPathStates: vi.fn(original.loadGitPathStates),
  };
});
vi.mock("../../../../src/main/infra/git/repo.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/git/repo.ts")>();
  return {
    ...original,
    getHeadSha: vi.fn(original.getHeadSha),
  };
});
vi.mock("../../../../src/main/infra/git/diff.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/git/diff.ts")>();
  return {
    ...original,
    loadRawDiff: vi.fn(original.loadRawDiff),
  };
});
vi.mock("../../../../src/main/services/changes/committed.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../../src/main/services/changes/committed.ts")>();
  return {
    ...original,
    loadCommittedChanges: vi.fn(original.loadCommittedChanges),
  };
});
vi.mock("../../../../src/main/services/review/review-state.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../../src/main/services/review/review-state.ts")>();
  return {
    ...original,
    computeReviewState: vi.fn(original.computeReviewState),
    saveFileReviewRecords: vi.fn(original.saveFileReviewRecords),
  };
});

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-review-service-test-"));
process.env.YURU_HOME = tempDir;

const { loadRawDiff } = await import("../../../../src/main/infra/git/diff.ts");
const { getHeadSha } = await import("../../../../src/main/infra/git/repo.ts");
const { loadCommittedChanges } = await import("../../../../src/main/services/changes/committed.ts");
const { loadGitPathStates } = await import("../../../../src/main/services/changes/path-states.ts");
const { computeReviewState, saveFileReviewRecords } =
  await import("../../../../src/main/services/review/review-state.ts");
const { Changes } = await import("../../../../src/main/services/changes/changes.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Review } = await import("../../../../src/main/services/review/review.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { buildWorktreeId } =
  await import("../../../../src/main/services/worktrees/worktree-identity.ts");

function createHarness(worktreePath: string) {
  const errors = new Errors({ onNoticesChanged: () => {} });
  const repos = new Repos({ onRepoListChanged: async () => {} });
  const gitHub = new GitHub({ errors });
  const worktrees = new Worktrees(
    { onRepoListChanged: async () => {}, onPullRequestChanged: () => {} },
    { repos, gitHub, errors },
  );
  vi.spyOn(worktrees, "resolveRoot").mockResolvedValue(worktreePath);

  const changes = new Changes({ errors, worktrees });
  const reviewChangedEvents: string[] = [];
  const review = new Review(
    {
      onReviewStateChanged: async (worktreeId) => {
        reviewChangedEvents.push(worktreeId);
      },
    },
    { changes, worktrees, errors },
  );
  return { changes, review, reviewChangedEvents };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("初回の loadGitState と getReviewState が並列に走っても git status は 1 回だけ実行する", async () => {
  const worktreePath = path.join(tempDir, "wt-1");
  const worktreeId = buildWorktreeId("repo-1", worktreePath);
  const { changes, review, reviewChangedEvents } = createHarness(worktreePath);

  const pathStates: GitPathState[] = [
    { path: "a.ts", indexStatus: "", worktreeStatus: "M", conflicted: false, ignored: false },
  ];
  vi.mocked(loadGitPathStates).mockResolvedValue(pathStates);
  vi.mocked(getHeadSha).mockResolvedValue("sha-1");
  vi.mocked(loadCommittedChanges).mockResolvedValue({
    base: { branch: "main", mergeBase: "base-sha" },
    entries: [],
    committedChanges: { kind: "ready", baseBranch: "main", files: [] },
  });
  vi.mocked(computeReviewState).mockResolvedValue({
    committed: [],
    staged: [],
    unstaged: ["a.ts"],
  });

  const [gitState, reviewState] = await Promise.all([
    changes.loadGitState(worktreeId),
    review.getReviewState(worktreeId),
  ]);

  assert.equal(vi.mocked(loadGitPathStates).mock.calls.length, 1);
  assert.equal(vi.mocked(loadCommittedChanges).mock.calls.length, 1);
  assert.deepEqual(gitState.pathStates, pathStates);
  assert.deepEqual(reviewState, { committed: [], staged: [], unstaged: ["a.ts"] });
  // 初回ロード時は onReviewStateChanged を余計に鳴らさない。
  assert.deepEqual(reviewChangedEvents, []);
});

test("2 回目の loadGitState 完了で対象 worktree の onReviewStateChanged を通知し、setFileReviewed は Changes を再走査しない", async () => {
  const worktreePath = path.join(tempDir, "wt-2");
  const worktreeId = buildWorktreeId("repo-1", worktreePath);
  const { changes, review, reviewChangedEvents } = createHarness(worktreePath);

  vi.mocked(loadGitPathStates).mockResolvedValue([]);
  vi.mocked(getHeadSha).mockResolvedValue("sha-1");
  vi.mocked(loadCommittedChanges).mockResolvedValue({
    base: { branch: "main", mergeBase: "base-sha" },
    entries: [],
    committedChanges: { kind: "ready", baseBranch: "main", files: [] },
  });
  vi.mocked(computeReviewState).mockResolvedValue({ committed: [], staged: [], unstaged: [] });
  vi.spyOn(changes, "resolveBaseBranch").mockResolvedValue({
    branch: "main",
    mergeBase: "base-sha",
  });
  vi.spyOn(changes, "loadDiffBuffers").mockResolvedValue({
    originalBuffer: Buffer.from("before"),
    currentBuffer: Buffer.from("after"),
  });
  vi.mocked(loadRawDiff).mockResolvedValue([]);
  vi.mocked(saveFileReviewRecords).mockImplementation(() => {});

  await changes.loadGitState(worktreeId);
  assert.deepEqual(reviewChangedEvents, []);

  await changes.loadGitState(worktreeId);
  assert.deepEqual(reviewChangedEvents, [worktreeId]);
  assert.equal(vi.mocked(loadGitPathStates).mock.calls.length, 2);

  // setFileReviewed は Review の変更通知だけを送り、Changes の git status は増やさない。
  await review.setFileReviewed(worktreeId, "a.ts", "unstaged", true);
  assert.deepEqual(reviewChangedEvents, [worktreeId, worktreeId]);
  assert.equal(vi.mocked(loadGitPathStates).mock.calls.length, 2);

  // キャッシュ済みのスナップショットから再計算するため、getReviewState でも git status は増えない。
  await review.getReviewState(worktreeId);
  assert.equal(vi.mocked(loadGitPathStates).mock.calls.length, 2);
});

test("review:state と review:file は同じスナップショットの Reviewed 状態を使い回し、setFileReviewed の後は計算し直す", async () => {
  const worktreePath = path.join(tempDir, "wt-3");
  const worktreeId = buildWorktreeId("repo-1", worktreePath);
  const { changes, review } = createHarness(worktreePath);

  vi.mocked(loadGitPathStates).mockResolvedValue([
    {
      path: "a.ts",
      indexStatus: "",
      worktreeStatus: "M",
      conflicted: false,
      ignored: false,
      unstagedLineStat: { added: 1, deleted: 0 },
    },
  ]);
  vi.mocked(getHeadSha).mockResolvedValue("sha-1");
  vi.mocked(loadCommittedChanges).mockResolvedValue({
    base: { branch: "main", mergeBase: "base-sha" },
    entries: [],
    committedChanges: { kind: "ready", baseBranch: "main", files: [] },
  });
  vi.mocked(computeReviewState).mockResolvedValue({ committed: [], staged: [], unstaged: ["a.ts"] });
  vi.spyOn(changes, "resolveBaseBranch").mockResolvedValue({
    branch: "main",
    mergeBase: "base-sha",
  });
  vi.spyOn(changes, "loadDiffBuffers").mockResolvedValue({
    originalBuffer: Buffer.from("before"),
    currentBuffer: Buffer.from("after"),
  });
  vi.mocked(loadRawDiff).mockResolvedValue([]);
  vi.mocked(saveFileReviewRecords).mockImplementation(() => {});

  await changes.loadGitState(worktreeId);
  const [reviewState, fileReview] = await Promise.all([
    review.getReviewState(worktreeId),
    review.getFileReviewState(worktreeId, "a.ts", "unstaged"),
  ]);
  assert.deepEqual(reviewState, { committed: [], staged: [], unstaged: ["a.ts"] });
  assert.deepEqual(fileReview, {
    lineStat: { added: 1, deleted: 0 },
    reviewable: true,
    reviewed: true,
  });
  assert.equal(vi.mocked(computeReviewState).mock.calls.length, 1);

  await review.setFileReviewed(worktreeId, "a.ts", "unstaged", false);
  await review.getFileReviewState(worktreeId, "a.ts", "unstaged");
  assert.equal(vi.mocked(computeReviewState).mock.calls.length, 2);
});
