import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, test, vi } from "vitest";
import type { RepoListItem } from "../../../../src/shared/worktrees.ts";
import type { WorktreeInfo } from "../../../../src/main/infra/git/worktree.ts";

vi.mock("../../../../src/main/infra/git/repo.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/git/repo.ts")>();
  return {
    ...original,
    getCurrentBranch: vi.fn(original.getCurrentBranch),
    getHeadSha: vi.fn(original.getHeadSha),
    isSupportedGitRepo: vi.fn(original.isSupportedGitRepo),
  };
});
vi.mock("../../../../src/main/infra/git/worktree.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../../src/main/infra/git/worktree.ts")>();
  return {
    ...original,
    isWorktreeDirty: vi.fn(original.isWorktreeDirty),
    listWorktrees: vi.fn(original.listWorktrees),
    removeWorktree: vi.fn(original.removeWorktree),
    removeWorktreeForce: vi.fn(original.removeWorktreeForce),
  };
});
vi.mock("../../../../src/main/services/worktrees/process-check.ts", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("../../../../src/main/services/worktrees/process-check.ts")
    >();
  return {
    ...original,
    listLiveProcessesInWorktree: vi.fn(original.listLiveProcessesInWorktree),
  };
});
vi.mock("../../../../src/main/services/worktrees/repo-list.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../../src/main/services/worktrees/repo-list.ts")>();
  return {
    ...original,
    loadRepoList: vi.fn(original.loadRepoList),
  };
});

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-worktrees-test-"));
const metadataPath = path.join(tempDir, "metadata.json");
process.env.YURU_METADATA_PATH = metadataPath;
process.env.YURU_HOME = tempDir;

const { getCurrentBranch, getHeadSha, isSupportedGitRepo } =
  await import("../../../../src/main/infra/git/repo.ts");
const { isWorktreeDirty, listWorktrees, removeWorktree } =
  await import("../../../../src/main/infra/git/worktree.ts");
const { listLiveProcessesInWorktree } =
  await import("../../../../src/main/services/worktrees/process-check.ts");
const { loadRepoList } = await import("../../../../src/main/services/worktrees/repo-list.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { toWorktreeId } = await import("../../../../src/main/services/worktrees/worktree-identity.ts");

function makeRepoListItem(
  repoId: string,
  repoPath: string,
  taskWorktreePath: string,
  branch: string,
  headSha: string,
): RepoListItem {
  return {
    id: repoId,
    repoPath,
    githubRepoSlug: "owner/repo",
    mainWorktree: {
      worktreeId: toWorktreeId(repoId, repoPath),
      worktreePath: repoPath,
      name: path.basename(repoPath),
      branch: "main",
      headSha: "main-sha",
      isMainWorktree: true,
    },
    taskWorktrees: [
      {
        worktreeId: toWorktreeId(repoId, taskWorktreePath),
        worktreePath: taskWorktreePath,
        name: path.basename(taskWorktreePath),
        branch,
        headSha,
      },
    ],
  };
}

function createHarness() {
  const errors = new Errors({ noticesChanged: () => {} });
  const repos = new Repos({ repoListChanged: async () => {} });
  const gitHub = new GitHub({ errors });
  const pullRequestChanges: string[] = [];
  let repoListChangedCount = 0;
  const worktrees = new Worktrees(
    {
      notifyRepoListChanged: async () => {
        repoListChangedCount += 1;
      },
      pullRequestChanged: (worktreeId) => {
        pullRequestChanges.push(worktreeId);
      },
    },
    { repos, gitHub, errors },
  );
  return {
    worktrees,
    repos,
    gitHub,
    errors,
    pullRequestChanges,
    getRepoListChangedCount: () => repoListChangedCount,
  };
}

beforeEach(() => {
  fs.rmSync(metadataPath, { force: true });
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("listRepos は PR 監視対象を更新し、branch か headSha が変わった worktree だけ pullRequestChanged を通知する", async () => {
  const repoPath = path.join(tempDir, "repo-a");
  const wt1 = path.join(repoPath, ".yuru", "worktrees", "feat-1");
  const wt2 = path.join(repoPath, ".yuru", "worktrees", "feat-2");
  const wt1Id = toWorktreeId("repo-a", wt1);
  const wt2Id = toWorktreeId("repo-a", wt2);

  const { worktrees, gitHub, pullRequestChanges } = createHarness();
  const getPullRequestSpy = vi
    .spyOn(gitHub.getGitHubStatus(), "getPullRequest")
    .mockReturnValue(null);

  const firstList: RepoListItem[] = [
    {
      ...makeRepoListItem("repo-a", repoPath, wt1, "feat-1", "sha-1"),
      taskWorktrees: [
        {
          worktreeId: wt1Id,
          worktreePath: wt1,
          name: "feat-1",
          branch: "feat-1",
          headSha: "sha-1",
        },
        {
          worktreeId: wt2Id,
          worktreePath: wt2,
          name: "feat-2",
          branch: "feat-2",
          headSha: "sha-2",
        },
      ],
    },
  ];
  const secondList: RepoListItem[] = [
    {
      ...makeRepoListItem("repo-a", repoPath, wt1, "feat-1", "sha-1-next"),
      taskWorktrees: [
        {
          worktreeId: wt1Id,
          worktreePath: wt1,
          name: "feat-1",
          branch: "feat-1",
          headSha: "sha-1-next",
        },
        {
          worktreeId: wt2Id,
          worktreePath: wt2,
          name: "feat-2",
          branch: "feat-2",
          headSha: "sha-2",
        },
      ],
    },
  ];

  vi.mocked(loadRepoList).mockResolvedValueOnce(firstList).mockResolvedValueOnce(secondList);

  await worktrees.listRepos();
  assert.deepEqual(pullRequestChanges, []);

  await worktrees.listRepos();
  assert.deepEqual(pullRequestChanges, [wt1Id]);

  worktrees.getPullRequest(wt1Id);
  assert.deepEqual(getPullRequestSpy.mock.calls, [["owner/repo", "feat-1", "sha-1-next"]]);
});

test("並行する listRepos で古い読み込みが後から終わっても最新の repoList を上書きしない", async () => {
  const repoPath = path.join(tempDir, "repo-race");
  const wt = path.join(repoPath, ".yuru", "worktrees", "feat");
  const wtId = toWorktreeId("repo-race", wt);

  const { worktrees, gitHub } = createHarness();
  const getPullRequestSpy = vi
    .spyOn(gitHub.getGitHubStatus(), "getPullRequest")
    .mockReturnValue(null);

  let resolveFirst!: (value: RepoListItem[]) => void;
  const firstPromise = new Promise<RepoListItem[]>((resolve) => {
    resolveFirst = resolve;
  });

  vi.mocked(loadRepoList)
    .mockReturnValueOnce(firstPromise)
    .mockResolvedValueOnce([makeRepoListItem("repo-race", repoPath, wt, "feat", "sha-new")]);

  const firstCall = worktrees.listRepos();
  const secondCall = worktrees.listRepos();
  await secondCall;

  resolveFirst([makeRepoListItem("repo-race", repoPath, wt, "feat", "sha-old")]);
  await firstCall;

  worktrees.getPullRequest(wtId);
  assert.deepEqual(getPullRequestSpy.mock.calls, [["owner/repo", "feat", "sha-new"]]);
});

test("findWorktree は worktreeId の repoId に一致する repo だけを調べ、他の repo を走査しない", async () => {
  const repoAPath = path.join(tempDir, "repo-1");
  const repoBPath = path.join(tempDir, "repo-2");
  const wtBPath = path.join(repoBPath, ".yuru", "worktrees", "feat-b");

  const { worktrees, repos } = createHarness();
  vi.spyOn(repos, "listRepos").mockReturnValue([
    { id: "repo-1", repoPath: repoAPath },
    { id: "repo-2", repoPath: repoBPath },
  ]);
  vi.spyOn(repos, "findById").mockImplementation((id) =>
    id === "repo-1"
      ? { id: "repo-1", repoPath: repoAPath }
      : id === "repo-2"
        ? { id: "repo-2", repoPath: repoBPath }
        : null,
  );
  vi.mocked(isSupportedGitRepo).mockResolvedValue(true);
  vi.mocked(getCurrentBranch).mockResolvedValue("main");
  vi.mocked(getHeadSha).mockResolvedValue("head-sha");
  vi.mocked(listWorktrees).mockResolvedValue([
    {
      path: wtBPath,
      branch: "feat-b",
      headSha: "sha-b",
      locked: false,
      createdAt: 0,
    } satisfies WorktreeInfo,
  ]);

  const found = await worktrees.findWorktree(toWorktreeId("repo-2", wtBPath));

  assert.deepEqual(found, {
    repoId: "repo-2",
    repoPath: repoBPath,
    worktreePath: wtBPath,
    branch: "feat-b",
    headSha: "sha-b",
    locked: false,
  });
  assert.deepEqual(vi.mocked(isSupportedGitRepo).mock.calls, [[repoBPath]]);
  assert.deepEqual(vi.mocked(listWorktrees).mock.calls, [[repoBPath]]);
});

test("findWorktreeRepo は worktreeId が持つ repoId から repo を解決する", () => {
  const repos = [
    { id: "repo-a", repoPath: "/repos/a" },
    { id: "repo-b", repoPath: "/repos/b" },
  ];
  fs.writeFileSync(metadataPath, JSON.stringify({ repos, taskWorktrees: [] }));
  const { worktrees } = createHarness();

  // worktree path にコロンが含まれても repoId だけを取り出す。
  const worktreeId = toWorktreeId("repo-b", "/repos/b/.yuru/worktrees/task:1");

  assert.deepEqual(worktrees.findWorktreeRepo(worktreeId), repos[1]);
});

test("findWorktreeRepo は未登録の repo と worktreeId でない文字列に null を返す", () => {
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({ repos: [{ id: "repo-a", repoPath: "/repos/a" }], taskWorktrees: [] }),
  );
  const { worktrees } = createHarness();

  assert.equal(worktrees.findWorktreeRepo(toWorktreeId("repo-b", "/repos/b")), null);
  assert.equal(worktrees.findWorktreeRepo("/repos/a"), null);
});

// git worktree list に出る 1 件。path 以外はこの後のテストでは見ない。
function gitWorktree(worktreePath: string): WorktreeInfo {
  return { path: worktreePath, branch: null, headSha: "sha", locked: false, createdAt: 0 };
}

test("findWorktreeId は Git worktree 一覧から path の worktree を探し、その ID を返す", async () => {
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({
      repos: [
        { id: "repo-a", repoPath: "/repos/a" },
        { id: "repo-b", repoPath: "/repos/b" },
      ],
      taskWorktrees: [],
    }),
  );
  const { worktrees } = createHarness();
  vi.mocked(isSupportedGitRepo).mockResolvedValue(true);
  vi.mocked(listWorktrees).mockImplementation(async (repoPath) =>
    repoPath === "/repos/a"
      ? [gitWorktree("/repos/a/.yuru/worktrees/task-a")]
      : [gitWorktree("/repos/b/.yuru/worktrees/task-b")],
  );

  const worktreeId = await worktrees.findWorktreeId("/repos/b/.yuru/worktrees/task-b/../task-b");

  assert.equal(worktreeId, toWorktreeId("repo-b", "/repos/b/.yuru/worktrees/task-b"));
  assert.deepEqual(vi.mocked(listWorktrees).mock.calls, [["/repos/a"], ["/repos/b"]]);
});

test("findWorktreeId は一致する Git worktree がなければ null を返す", async () => {
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({ repos: [{ id: "repo-a", repoPath: "/repos/a" }], taskWorktrees: [] }),
  );
  const { worktrees } = createHarness();
  vi.mocked(isSupportedGitRepo).mockResolvedValue(true);
  vi.mocked(listWorktrees).mockResolvedValue([gitWorktree("/repos/a/.yuru/worktrees/task-a")]);

  assert.equal(await worktrees.findWorktreeId("/repos/a/.yuru/worktrees/missing"), null);
});

test("findWorktreeId は利用できない登録 repo を読み飛ばす", async () => {
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({
      repos: [
        { id: "missing", repoPath: "/repos/missing" },
        { id: "repo-a", repoPath: "/repos/a" },
      ],
      taskWorktrees: [],
    }),
  );
  const { worktrees } = createHarness();
  vi.mocked(isSupportedGitRepo).mockImplementation(
    async (repoPath) => repoPath !== "/repos/missing",
  );
  vi.mocked(listWorktrees).mockResolvedValue([gitWorktree("/repos/a/.yuru/worktrees/task-a")]);

  const worktreeId = await worktrees.findWorktreeId("/repos/a/.yuru/worktrees/task-a");

  assert.equal(worktreeId, toWorktreeId("repo-a", "/repos/a/.yuru/worktrees/task-a"));
  assert.deepEqual(vi.mocked(listWorktrees).mock.calls, [["/repos/a"]]);
});

test("listTaskWorktreePathsByRepo は repo ごとの task worktree の path を正規化して返し、読めなかった repo は理由を返す", async () => {
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({
      repos: [
        { id: "repo-a", repoPath: "/repos/a" },
        { id: "repo-b", repoPath: "/repos/b" },
      ],
      taskWorktrees: [],
    }),
  );
  const { worktrees } = createHarness();
  const listError = new Error("cannot list worktrees");
  vi.mocked(listWorktrees).mockImplementation(async (repoPath) => {
    if (repoPath === "/repos/b") {
      throw listError;
    }
    return [gitWorktree("/repos/a/.yuru/worktrees/task-a/.")];
  });

  assert.deepEqual(await worktrees.listTaskWorktreePathsByRepo(), [
    {
      repoId: "repo-a",
      repoPath: "/repos/a",
      worktreePaths: { ok: true, data: ["/repos/a/.yuru/worktrees/task-a"] },
    },
    { repoId: "repo-b", repoPath: "/repos/b", worktreePaths: { ok: false, error: listError } },
  ]);
});

test("findWorktree は main worktree の path も正規化して返す", async () => {
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({ repos: [{ id: "repo-a", repoPath: "/repos/a/" }], taskWorktrees: [] }),
  );
  const { worktrees } = createHarness();
  vi.mocked(isSupportedGitRepo).mockResolvedValue(true);
  vi.mocked(getCurrentBranch).mockResolvedValue("main");
  vi.mocked(getHeadSha).mockResolvedValue("head-sha");

  const found = await worktrees.findWorktree(toWorktreeId("repo-a", "/repos/a/"));

  assert.equal(found?.worktreePath, "/repos/a");
});

test("executeRemoval は削除の失敗や早期 return でも一覧を再取得する", async () => {
  const taskPath = "/repos/a/.yuru/worktrees/task-a";
  const taskId = toWorktreeId("repo-a", taskPath);
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({ repos: [{ id: "repo-a", repoPath: "/repos/a" }], taskWorktrees: [] }),
  );
  const { worktrees, getRepoListChangedCount } = createHarness();

  // 既に存在しない worktree でも一覧を再取得してから例外を投げる。
  vi.mocked(listWorktrees).mockResolvedValue([]);
  await assert.rejects(() => worktrees.executeRemoval(taskId, false), /no longer exists/);
  assert.equal(getRepoListChangedCount(), 1);

  // dirty で中断したときも warning と fail を返しつつ一覧を再取得する。
  vi.mocked(listWorktrees).mockResolvedValue([gitWorktree(taskPath)]);
  vi.mocked(listLiveProcessesInWorktree).mockResolvedValue([]);
  vi.mocked(removeWorktree).mockRejectedValue(new Error("worktree contains modified files"));
  vi.mocked(isWorktreeDirty).mockResolvedValue(true);
  const dirtyResult = await worktrees.executeRemoval(taskId, false);
  assert.deepEqual(dirtyResult, { ok: false, error: { kind: "became-dirty" } });
  assert.equal(getRepoListChangedCount(), 2);
});

test("executeRemoval は onRemoved リスナーが失敗しても残りの掃除と一覧再取得を実行する", async () => {
  const taskPath = "/repos/a/.yuru/worktrees/task-a";
  const taskId = toWorktreeId("repo-a", taskPath);
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({ repos: [{ id: "repo-a", repoPath: "/repos/a" }], taskWorktrees: [] }),
  );
  const { worktrees, errors, getRepoListChangedCount } = createHarness();
  const called: string[] = [];
  worktrees.addRemovalListener({
    onRemoved: () => {
      called.push("first");
      throw new Error("first cleanup failed");
    },
  });
  worktrees.addRemovalListener({
    onRemoved: () => {
      called.push("second");
    },
  });
  worktrees.addRemovalListener({
    onRemoved: () => {
      called.push("third");
      throw new Error("third cleanup failed");
    },
  });

  vi.mocked(listWorktrees).mockResolvedValue([gitWorktree(taskPath)]);
  vi.mocked(listLiveProcessesInWorktree).mockResolvedValue([]);
  vi.mocked(removeWorktree).mockResolvedValue();

  await assert.rejects(() => worktrees.executeRemoval(taskId, false), /first cleanup failed/);
  assert.deepEqual(called, ["first", "second", "third"]);
  assert.equal(getRepoListChangedCount(), 1);
  assert.equal(
    errors.listErrorNotices().some((notice) => notice.message.includes("third cleanup failed")),
    true,
  );
});
