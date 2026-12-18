import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, test, vi } from "vitest";

import { isSupportedGitRepo } from "../../src/main/infra/git/repo.ts";
import { listWorktrees, type WorktreeInfo } from "../../src/main/infra/git/worktree.ts";

// git worktree list と、repo が使えるかの判定は、テストごとに偽物にできるようにしておく。
// 偽物にしないテストでは本物の git が動く。
vi.mock("../../src/main/infra/git/worktree.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/main/infra/git/worktree.ts")>();
  return { ...original, listWorktrees: vi.fn(original.listWorktrees) };
});
vi.mock("../../src/main/infra/git/repo.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/main/infra/git/repo.ts")>();
  return { ...original, isSupportedGitRepo: vi.fn(original.isSupportedGitRepo) };
});

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-metadata-test-"));
const metadataPath = path.join(tempDir, "metadata.json");
process.env.YURU_METADATA_PATH = metadataPath;
process.env.YURU_HOME = tempDir;

const { loadMetadata } = await import("../../src/main/metadata.ts");
const { findRepoByPath, loadRepos, saveRepoOrder } =
  await import("../../src/main/services/repos/repo-metadata.ts");
const { saveWorktreeOrder } =
  await import("../../src/main/services/worktrees/worktree-order-metadata.ts");
const {
  attachPrimarySessionByPath,
  detachPrimarySessionByPath,
  removeTaskWorktreeByPath,
  savePrimarySessionOrder,
  upsertTaskWorktree,
} = await import("../../src/main/services/sessions/primary-session-metadata.ts");
const { loadRepoList } = await import("../../src/main/services/worktrees/repo-list.ts");
const { Repos } = await import("../../src/main/services/repos/repos.ts");
const { cleanupStaleTaskWorktrees } =
  await import("../../src/main/services/sessions/task-worktree-cleanup.ts");
const { saveTaskWorktreeOrder } =
  await import("../../src/main/services/worktrees/worktree-order.ts");
const { toWorktreeId } = await import("../../src/main/services/worktrees/worktree-identity.ts");
const { toSessionKey } = await import("../../src/main/services/sessions/session-identity.ts");

function reset() {
  fs.rmSync(metadataPath, { force: true });
}

function seed(metadata: unknown): void {
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));
}

// metadata.json に metadata を書いて、Yuru として読み直す。
function loadSeeded(metadata: unknown) {
  seed(metadata);
  return loadMetadata();
}

// このテストの間、git worktree list が repo ごとに worktreesByRepoPath の値を返す。
// path・branch・headSha 以外は、このテストでは見ない。
function answerWorktrees(
  worktreesByRepoPath: ReadonlyMap<string, Pick<WorktreeInfo, "path" | "branch" | "headSha">[]>,
): void {
  vi.mocked(listWorktrees).mockImplementation(async (repoPath) =>
    (worktreesByRepoPath.get(repoPath) ?? []).map((worktree) => ({
      locked: false,
      createdAt: 0,
      ...worktree,
    })),
  );
}

// GitHub の repository 名は引かない (origin が GitHub でない repo と同じ)。
const noGitHubRepoSlug = async () => null;

function runGit(args: string[], cwd: string, envOverrides: NodeJS.ProcessEnv = {}): void {
  // git hook 経由でテストが走ると GIT_DIR / GIT_WORK_TREE が設定されており、
  // そのまま継承すると一時リポジトリではなく本物のリポジトリを操作してしまう
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Yuru Test",
    GIT_AUTHOR_EMAIL: "yuru@example.test",
    GIT_COMMITTER_NAME: "Yuru Test",
    GIT_COMMITTER_EMAIL: "yuru@example.test",
    ...envOverrides,
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  execFileSync("git", args, { cwd, stdio: "ignore", env });
}

let repoSequence = 0;
function createGitRepo(name: string): string {
  const repoPath = path.join(tempDir, `${name}-${repoSequence++}`);
  fs.mkdirSync(repoPath);
  runGit(["init"], repoPath);
  runGit(["symbolic-ref", "HEAD", "refs/heads/main"], repoPath);
  return repoPath;
}

beforeEach(() => {
  reset();
  vi.mocked(listWorktrees).mockReset();
  vi.mocked(isSupportedGitRepo).mockReset();
});
afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));

test("loadMetadata は repos 未定義でも空配列を返す", () => {
  assert.deepEqual(loadSeeded({}), { repos: [], taskWorktrees: [] });
});

test("loadMetadata は repoPath・worktreeOrder・worktreePath を正規化する", () => {
  const result = loadSeeded({
    repos: [
      {
        id: "repo-1",
        repoPath: "/tmp/repo/",
        worktreeOrder: ["/tmp/repo/wt-a/", "/tmp/repo/sub/../wt-b"],
      },
    ],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo/wt-a/",
        primarySessions: [{ provider: "claude", agentSessionId: "abc" }],
      },
    ],
  });

  assert.deepEqual(result, {
    repos: [
      {
        id: "repo-1",
        repoPath: "/tmp/repo",
        worktreeOrder: ["/tmp/repo/wt-a", "/tmp/repo/wt-b"],
      },
    ],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo/wt-a",
        primarySessions: [{ provider: "claude", agentSessionId: "abc" }],
      },
    ],
  });
});

test("loadMetadata は taskWorktrees の primarySessions を読み取る", () => {
  const result = loadSeeded({
    repos: [],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt",
        primarySessions: [
          { provider: "claude", agentSessionId: "abc" },
          { provider: "codex", agentSessionId: "session_def" },
        ],
      },
    ],
  });
  assert.deepEqual(result.taskWorktrees[0].primarySessions, [
    { provider: "claude", agentSessionId: "abc" },
    { provider: "codex", agentSessionId: "session_def" },
  ]);
});

test("loadMetadata は旧 primarySession を単要素配列に migrate する", () => {
  const result = loadSeeded({
    repos: [],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt",
        primarySession: { provider: "claude", agentSessionId: "abc" },
      },
    ],
  });

  assert.deepEqual(result.taskWorktrees[0].primarySessions, [
    { provider: "claude", agentSessionId: "abc" },
  ]);
});

test("loadMetadata は旧 providerSessionId を agentSessionId として読む", () => {
  const result = loadSeeded({
    repos: [],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt",
        primarySessions: [{ provider: "claude", providerSessionId: "abc" }],
      },
    ],
  });

  assert.deepEqual(result.taskWorktrees[0].primarySessions, [
    { provider: "claude", agentSessionId: "abc" },
  ]);
});

test("loadMetadata は空や文字列以外の provider を弾く", () => {
  for (const invalidProvider of ["", 123, null]) {
    assert.throws(() =>
      loadSeeded({
        repos: [],
        taskWorktrees: [
          {
            repoId: "repo-1",
            worktreePath: "/tmp/wt",
            primarySessions: [{ provider: invalidProvider, agentSessionId: "abc" }],
          },
        ],
      }),
    );
  }
});

test("loadMetadata は非対応の provider の記録も落とさずに読み込む", () => {
  const result = loadSeeded({
    repos: [],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-a",
        primarySessions: [
          { provider: "kimi", agentSessionId: "kimi-1" },
          { provider: "claude", agentSessionId: "claude-1" },
        ],
      },
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-b",
        primarySession: { provider: "kimi", agentSessionId: "kimi-legacy" },
      },
    ],
  });

  assert.deepEqual(result.taskWorktrees[0].primarySessions, [
    { provider: "kimi", agentSessionId: "kimi-1" },
    { provider: "claude", agentSessionId: "claude-1" },
  ]);
  assert.deepEqual(result.taskWorktrees[1].primarySessions, [
    { provider: "kimi", agentSessionId: "kimi-legacy" },
  ]);
});

test("loadMetadata は型違いの repos を弾く", () => {
  assert.throws(() => loadSeeded({ repos: "not-array" }));
});

test("loadMetadata は配列ではない primarySessions を弾く", () => {
  assert.throws(() =>
    loadSeeded({
      taskWorktrees: [{ repoId: "repo-1", worktreePath: "/tmp/wt", primarySessions: {} }],
    }),
  );
});

test("findRepoByPath は登録済みの repo を返す", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [],
  });
  assert.deepEqual(findRepoByPath("/tmp/repo"), {
    id: "repo-1",
    repoPath: "/tmp/repo",
  });
  assert.equal(findRepoByPath("/tmp/missing"), null);
});

test("loadRepoList は metadata の repo と Git worktree を一覧にして返す", async () => {
  const repoA = createGitRepo("repo-a");
  const repoB = createGitRepo("repo-b");
  const taskA = path.join(repoA, ".yuru/worktrees/task-a");
  const taskB = path.join(repoA, ".yuru/worktrees/task-b");
  const gitOnly = path.join(repoA, ".yuru/worktrees/git-only");
  const missingTask = path.join(repoA, ".yuru/worktrees/missing-task");
  seed({
    repos: [
      { id: "repo-1", repoPath: repoA },
      { id: "repo-2", repoPath: repoB },
    ],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: taskA,
        primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
      },
      {
        repoId: "repo-1",
        worktreePath: taskB,
      },
      {
        repoId: "repo-1",
        worktreePath: missingTask,
        primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
      },
    ],
  });
  answerWorktrees(
    new Map([
      [
        repoA,
        [
          { path: taskA, branch: "task-a", headSha: "abc1234abc1234abc1234abc1234abc1234abc12" },
          { path: taskB, branch: "task-b", headSha: "abc1234abc1234abc1234abc1234abc1234abc12" },
          {
            path: gitOnly,
            branch: "git-only",
            headSha: "abc1234abc1234abc1234abc1234abc1234abc12",
          },
        ],
      ],
      [repoB, []],
    ]),
  );

  assert.deepEqual(await loadRepoList(loadRepos(), noGitHubRepoSlug), [
    {
      id: "repo-1",
      repoPath: repoA,
      mainWorktree: {
        worktreeId: toWorktreeId("repo-1", repoA),
        worktreePath: repoA,
        name: path.basename(repoA),
        branch: "main",
        headSha: null,
        headCommittedAt: undefined,
        isMainWorktree: true,
      },
      taskWorktrees: [
        {
          worktreeId: toWorktreeId("repo-1", taskA),
          worktreePath: taskA,
          name: "task-a",
          branch: "task-a",
          headSha: "abc1234abc1234abc1234abc1234abc1234abc12",
          headCommittedAt: undefined,
        },
        {
          worktreeId: toWorktreeId("repo-1", taskB),
          worktreePath: taskB,
          name: "task-b",
          branch: "task-b",
          headSha: "abc1234abc1234abc1234abc1234abc1234abc12",
          headCommittedAt: undefined,
        },
        {
          worktreeId: toWorktreeId("repo-1", gitOnly),
          worktreePath: gitOnly,
          name: "git-only",
          branch: "git-only",
          headSha: "abc1234abc1234abc1234abc1234abc1234abc12",
          headCommittedAt: undefined,
        },
      ],
    },
    {
      id: "repo-2",
      repoPath: repoB,
      mainWorktree: {
        worktreeId: toWorktreeId("repo-2", repoB),
        worktreePath: repoB,
        name: path.basename(repoB),
        branch: "main",
        headSha: null,
        headCommittedAt: undefined,
        isMainWorktree: true,
      },
      taskWorktrees: [],
    },
  ]);
});

test("loadRepoList は main worktree を repo item に返す", async () => {
  const repoPath = path.join(tempDir, "repo-main");
  fs.mkdirSync(repoPath);
  runGit(["init"], repoPath);
  runGit(["checkout", "-B", "main"], repoPath);
  const committedAt = "2026-07-19T12:34:56+09:00";
  runGit(["commit", "--allow-empty", "-m", "init"], repoPath, {
    GIT_COMMITTER_DATE: committedAt,
  });
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  vi.mocked(listWorktrees).mockImplementation(async () => []);
  const result = await loadRepoList(loadRepos(), noGitHubRepoSlug);

  assert.equal(result[0].mainWorktree.worktreeId, toWorktreeId("repo-1", repoPath));
  assert.equal(result[0].mainWorktree.worktreePath, repoPath);
  assert.equal(result[0].mainWorktree.branch, "main");
  assert.equal(result[0].mainWorktree.headCommittedAt, Date.parse(committedAt));
  assert.equal(result[0].mainWorktree.isMainWorktree, true);
});

test("loadRepoList は detached HEAD の main worktree を branch null で返す", async () => {
  const repoPath = path.join(tempDir, "repo-detached-main");
  fs.mkdirSync(repoPath);
  runGit(["init"], repoPath);
  runGit(["checkout", "-B", "main"], repoPath);
  runGit(["commit", "--allow-empty", "-m", "init"], repoPath);
  runGit(["checkout", "--detach", "HEAD"], repoPath);
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  vi.mocked(listWorktrees).mockImplementation(async () => []);
  const result = await loadRepoList(loadRepos(), noGitHubRepoSlug);

  assert.equal(result[0].mainWorktree.worktreeId, toWorktreeId("repo-1", repoPath));
  assert.equal(result[0].mainWorktree.branch, null);
  assert.match(result[0].mainWorktree.headSha ?? "", /^[0-9a-f]{40}$/);
  assert.equal(result[0].mainWorktree.isMainWorktree, true);
});

test("loadRepoList は HEAD がない main worktree も返す", async () => {
  const repoPath = path.join(tempDir, "repo-empty-main");
  fs.mkdirSync(repoPath);
  runGit(["init"], repoPath);
  runGit(["symbolic-ref", "HEAD", "refs/heads/main"], repoPath);
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  vi.mocked(listWorktrees).mockImplementation(async () => []);
  const result = await loadRepoList(loadRepos(), noGitHubRepoSlug);

  assert.equal(result[0].mainWorktree.worktreeId, toWorktreeId("repo-1", repoPath));
  assert.equal(result[0].mainWorktree.branch, "main");
  assert.equal(result[0].mainWorktree.headSha, null);
  assert.equal(result[0].mainWorktree.headCommittedAt, undefined);
  assert.equal(result[0].mainWorktree.isMainWorktree, true);
});

test("loadRepoList は Git repo ではない metadata repo を返さない", async () => {
  const repoPath = path.join(tempDir, "not-a-git-repo");
  fs.mkdirSync(repoPath);
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  assert.deepEqual(await loadRepoList(loadRepos(), noGitHubRepoSlug), []);
});

test("loadRepoList は消えた metadata repo を返さない", async () => {
  const repoPath = path.join(tempDir, "missing-git-repo");
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  assert.deepEqual(await loadRepoList(loadRepos(), noGitHubRepoSlug), []);
});

test("loadRepoList は bare repo を返さない", async () => {
  const repoPath = path.join(tempDir, "bare-repo");
  fs.mkdirSync(repoPath);
  runGit(["init", "--bare"], repoPath);
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  assert.deepEqual(await loadRepoList(loadRepos(), noGitHubRepoSlug), []);
});

test("loadRepoList は valid repo の worktree list 失敗を握りつぶさない", async () => {
  const repoPath = createGitRepo("repo-list-fails");
  seed({
    repos: [{ id: "repo-1", repoPath }],
    taskWorktrees: [],
  });

  vi.mocked(listWorktrees).mockRejectedValue(new Error("list failed"));

  await assert.rejects(() => loadRepoList(loadRepos(), noGitHubRepoSlug), /list failed/);
});

test("loadRepoList は worktreeOrder の順に task worktree を並べる", async () => {
  const repoPath = createGitRepo("repo-order");
  seed({
    repos: [
      {
        id: "repo-1",
        repoPath,
        worktreeOrder: [`${repoPath}/wt-c`, `${repoPath}/wt-a`],
      },
    ],
    taskWorktrees: [],
  });
  const gitWorktrees = [
    { path: `${repoPath}/wt-a`, branch: "a", headSha: "a".repeat(40), locked: false, createdAt: 1 },
    { path: `${repoPath}/wt-b`, branch: "b", headSha: "b".repeat(40), locked: false, createdAt: 2 },
    { path: `${repoPath}/wt-c`, branch: "c", headSha: "c".repeat(40), locked: false, createdAt: 3 },
  ];

  answerWorktrees(new Map([[repoPath, gitWorktrees]]));
  const result = await loadRepoList(loadRepos(), noGitHubRepoSlug);

  assert.deepEqual(
    result[0].taskWorktrees.map((worktree) => worktree.name),
    ["wt-c", "wt-a", "wt-b"],
  );
});

test("loadRepoList は worktreeOrder に残った実在しない path を無視する", async () => {
  const repoPath = createGitRepo("repo-order-stale");
  seed({
    repos: [
      {
        id: "repo-1",
        repoPath,
        worktreeOrder: [`${repoPath}/wt-removed`, `${repoPath}/wt-b`, `${repoPath}/wt-a`],
      },
    ],
    taskWorktrees: [],
  });
  const gitWorktrees = [
    { path: `${repoPath}/wt-a`, branch: "a", headSha: "a".repeat(40), locked: false, createdAt: 1 },
    { path: `${repoPath}/wt-b`, branch: "b", headSha: "b".repeat(40), locked: false, createdAt: 2 },
  ];

  answerWorktrees(new Map([[repoPath, gitWorktrees]]));
  const result = await loadRepoList(loadRepos(), noGitHubRepoSlug);

  assert.deepEqual(
    result[0].taskWorktrees.map((worktree) => worktree.name),
    ["wt-b", "wt-a"],
  );
});

test("loadRepoList は worktreeOrder を renderer へ渡さない", async () => {
  const repoPath = createGitRepo("repo-order-hidden");
  seed({
    repos: [{ id: "repo-1", repoPath, worktreeOrder: [`${repoPath}/wt-a`] }],
    taskWorktrees: [],
  });

  vi.mocked(listWorktrees).mockImplementation(async () => []);
  const result = await loadRepoList(loadRepos(), noGitHubRepoSlug);

  assert.deepEqual(Object.keys(result[0]).sort(), [
    "id",
    "mainWorktree",
    "repoPath",
    "taskWorktrees",
  ]);
});

test("Repos.cleanupBroken は Git repo でなくなった repo を削除し、primary session の記録には触れない", async () => {
  seed({
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
    ],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/keep",
        primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
      },
      {
        repoId: "repo-2",
        worktreePath: "/tmp/repo-b/worktrees/gone",
        primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
      },
    ],
  });

  vi.mocked(isSupportedGitRepo).mockImplementation(async (repoPath) => repoPath === "/tmp/repo-a");
  const removedRepos = await new Repos({ repoListChanged: async () => {} }).cleanupBroken();

  assert.deepEqual(removedRepos, [{ id: "repo-2", repoPath: "/tmp/repo-b" }]);
  assert.deepEqual(loadMetadata(), {
    repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/keep",
        primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
      },
      {
        repoId: "repo-2",
        worktreePath: "/tmp/repo-b/worktrees/gone",
        primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
      },
    ],
  });
});

test("Repos.cleanupBroken は全 repo が有効なら metadata を書き換えない", async () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }],
    taskWorktrees: [
      {
        repoId: "unknown-repo",
        worktreePath: "/tmp/unknown/worktrees/orphan",
        primarySessions: [],
      },
    ],
  });
  const before = fs.readFileSync(metadataPath, "utf8");

  vi.mocked(isSupportedGitRepo).mockImplementation(async () => true);
  const removedRepos = await new Repos({ repoListChanged: async () => {} }).cleanupBroken();

  assert.deepEqual(removedRepos, []);
  assert.equal(fs.readFileSync(metadataPath, "utf8"), before);
});

test("cleanupStaleTaskWorktrees は一覧を読めた repo の stale task worktree を削除する", () => {
  seed({
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
    ],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/keep",
        primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
      },
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/stale",
        primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
      },
      {
        repoId: "repo-2",
        worktreePath: "/tmp/repo-b/worktrees/stale",
        primarySessions: [],
      },
    ],
  });
  const listError = new Error("cannot list worktrees");

  const result = cleanupStaleTaskWorktrees([
    {
      repoId: "repo-1",
      repoPath: "/tmp/repo-a",
      worktreePaths: { ok: true, data: ["/tmp/repo-a/worktrees/keep"] },
    },
    { repoId: "repo-2", repoPath: "/tmp/repo-b", worktreePaths: { ok: false, error: listError } },
  ]);

  assert.equal(result.removedTaskWorktreeCount, 1);
  assert.deepEqual(result.skippedRepos, [
    { repoId: "repo-2", repoPath: "/tmp/repo-b", error: listError },
  ]);
  assert.deepEqual(loadMetadata().taskWorktrees, [
    {
      repoId: "repo-1",
      worktreePath: "/tmp/repo-a/worktrees/keep",
      primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
    },
    {
      repoId: "repo-2",
      worktreePath: "/tmp/repo-b/worktrees/stale",
      primarySessions: [],
    },
  ]);
});

test("cleanupStaleTaskWorktrees は登録されていない repo の記録を削除する", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/keep",
        primarySessions: [],
      },
      {
        repoId: "removed-repo",
        worktreePath: "/tmp/removed/worktrees/orphan",
        primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
      },
    ],
  });

  const result = cleanupStaleTaskWorktrees([
    {
      repoId: "repo-1",
      repoPath: "/tmp/repo-a",
      worktreePaths: { ok: true, data: ["/tmp/repo-a/worktrees/keep"] },
    },
  ]);

  assert.equal(result.removedTaskWorktreeCount, 1);
  assert.deepEqual(result.skippedRepos, []);
  assert.deepEqual(loadMetadata().taskWorktrees, [
    {
      repoId: "repo-1",
      worktreePath: "/tmp/repo-a/worktrees/keep",
      primarySessions: [],
    },
  ]);
});

test("cleanupStaleTaskWorktrees は worktreePath の末尾スラッシュなど表記揺れで実在する記録を消さない", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo-a/" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/keep/",
        primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
      },
    ],
  });

  const result = cleanupStaleTaskWorktrees([
    {
      repoId: "repo-1",
      repoPath: "/tmp/repo-a",
      worktreePaths: { ok: true, data: ["/tmp/repo-a/worktrees/keep"] },
    },
  ]);

  assert.equal(result.removedTaskWorktreeCount, 0);
  assert.deepEqual(loadMetadata().taskWorktrees, [
    {
      repoId: "repo-1",
      worktreePath: "/tmp/repo-a/worktrees/keep",
      primarySessions: [{ provider: "codex", agentSessionId: "codex-1" }],
    },
  ]);
});

test("cleanupStaleTaskWorktrees は一覧を読めなかった repo の metadata を変更しない", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/repo-a/worktrees/stale",
        primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
      },
    ],
  });

  const result = cleanupStaleTaskWorktrees([
    {
      repoId: "repo-1",
      repoPath: "/tmp/repo-a",
      worktreePaths: { ok: false, error: new Error("cannot list worktrees") },
    },
  ]);

  assert.equal(result.removedTaskWorktreeCount, 0);
  assert.deepEqual(
    result.skippedRepos.map(({ repoId, repoPath }) => ({ repoId, repoPath })),
    [{ repoId: "repo-1", repoPath: "/tmp/repo-a" }],
  );
  assert.deepEqual(loadMetadata().taskWorktrees, [
    {
      repoId: "repo-1",
      worktreePath: "/tmp/repo-a/worktrees/stale",
      primarySessions: [{ provider: "claude", agentSessionId: "claude-1" }],
    },
  ]);
});

test("saveRepoOrder は送られた ID の順に repos を書く", () => {
  seed({
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
      { id: "repo-3", repoPath: "/tmp/repo-c" },
    ],
    taskWorktrees: [
      { repoId: "repo-2", worktreePath: "/tmp/repo-b/worktrees/x", primarySessions: [] },
    ],
  });

  saveRepoOrder(["repo-3", "repo-1", "repo-2"]);

  assert.deepEqual(loadMetadata(), {
    repos: [
      { id: "repo-3", repoPath: "/tmp/repo-c" },
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
    ],
    taskWorktrees: [
      { repoId: "repo-2", worktreePath: "/tmp/repo-b/worktrees/x", primarySessions: [] },
    ],
  });
});

test("saveRepoOrder は送られなかった repo を末尾に残し、task worktree にも触れない", () => {
  seed({
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
    ],
    taskWorktrees: [
      { repoId: "repo-1", worktreePath: "/tmp/repo-a/worktrees/keep", primarySessions: [] },
      { repoId: "repo-2", worktreePath: "/tmp/repo-b/worktrees/gone", primarySessions: [] },
    ],
  });

  saveRepoOrder(["repo-1"]);

  assert.deepEqual(loadMetadata(), {
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
    ],
    taskWorktrees: [
      { repoId: "repo-1", worktreePath: "/tmp/repo-a/worktrees/keep", primarySessions: [] },
      { repoId: "repo-2", worktreePath: "/tmp/repo-b/worktrees/gone", primarySessions: [] },
    ],
  });
});

test("saveRepoOrder は知らない ID を無視する", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }],
    taskWorktrees: [],
  });

  saveRepoOrder(["missing-repo", "repo-1"]);

  assert.deepEqual(loadMetadata().repos, [{ id: "repo-1", repoPath: "/tmp/repo-a" }]);
});

test("loadMetadata は repo の worktreeOrder を読み取る", () => {
  const metadata = loadSeeded({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo", worktreeOrder: ["/tmp/wt-b", "/tmp/wt-a"] }],
  });

  assert.deepEqual(metadata.repos[0].worktreeOrder, ["/tmp/wt-b", "/tmp/wt-a"]);
});

test("loadMetadata は文字列以外を含む worktreeOrder を弾く", () => {
  assert.throws(() =>
    loadSeeded({
      repos: [{ id: "repo-1", repoPath: "/tmp/repo", worktreeOrder: ["/tmp/wt", 1] }],
    }),
  );
});

test("saveWorktreeOrder は対象 repo にだけ並びを書く", () => {
  seed({
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a" },
      { id: "repo-2", repoPath: "/tmp/repo-b", worktreeOrder: ["/tmp/repo-b/wt-1"] },
    ],
    taskWorktrees: [],
  });

  saveWorktreeOrder("repo-1", ["/tmp/repo-a/wt-2", "/tmp/repo-a/wt-1"]);

  assert.deepEqual(loadMetadata().repos, [
    {
      id: "repo-1",
      repoPath: "/tmp/repo-a",
      worktreeOrder: ["/tmp/repo-a/wt-2", "/tmp/repo-a/wt-1"],
    },
    { id: "repo-2", repoPath: "/tmp/repo-b", worktreeOrder: ["/tmp/repo-b/wt-1"] },
  ]);
});

test("saveWorktreeOrder は知らない repo なら失敗する", () => {
  seed({ repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }], taskWorktrees: [] });

  assert.throws(() => saveWorktreeOrder("repo-2", ["/tmp/repo-a/wt-1"]));
});

function gitWorktree(worktreePath: string): WorktreeInfo {
  return { path: worktreePath, branch: "b", headSha: "s".repeat(40), locked: false, createdAt: 1 };
}

test("saveTaskWorktreeOrder は今ある worktree と顔ぶれが同じなら並びを書く", async () => {
  seed({ repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }], taskWorktrees: [] });

  answerWorktrees(
    new Map([["/tmp/repo-a", [gitWorktree("/tmp/repo-a/wt-1"), gitWorktree("/tmp/repo-a/wt-2")]]]),
  );
  const saved = await saveTaskWorktreeOrder({ id: "repo-1", repoPath: "/tmp/repo-a" }, [
    "/tmp/repo-a/wt-2",
    "/tmp/repo-a/wt-1",
  ]);

  assert.equal(saved, true);
  assert.deepEqual(loadMetadata().repos[0].worktreeOrder, ["/tmp/repo-a/wt-2", "/tmp/repo-a/wt-1"]);
});

test("saveTaskWorktreeOrder は顔ぶれが違うなら何も書かない", async () => {
  seed({ repos: [{ id: "repo-1", repoPath: "/tmp/repo-a" }], taskWorktrees: [] });

  answerWorktrees(
    new Map([
      [
        "/tmp/repo-a",
        [
          gitWorktree("/tmp/repo-a/wt-1"),
          gitWorktree("/tmp/repo-a/wt-2"),
          gitWorktree("/tmp/repo-a/wt-3"),
        ],
      ],
    ]),
  );
  const saved = await saveTaskWorktreeOrder({ id: "repo-1", repoPath: "/tmp/repo-a" }, [
    "/tmp/repo-a/wt-2",
    "/tmp/repo-a/wt-1",
  ]);

  assert.equal(saved, false);
  assert.equal(loadMetadata().repos[0].worktreeOrder, undefined);
});

test("upsertTaskWorktree は新規登録する", () => {
  seed({ repos: [{ id: "repo-1", repoPath: "/tmp/repo" }], taskWorktrees: [] });
  upsertTaskWorktree("repo-1", "/tmp/wt");

  const taskWorktrees = loadMetadata().taskWorktrees;
  assert.equal(taskWorktrees.length, 1);
  assert.equal(taskWorktrees[0].repoId, "repo-1");
  assert.equal(taskWorktrees[0].worktreePath, "/tmp/wt");
  assert.deepEqual(taskWorktrees[0].primarySessions, []);
});

test("upsertTaskWorktree は同一 path を二重登録しない", () => {
  seed({ repos: [], taskWorktrees: [] });
  upsertTaskWorktree("repo-1", "/tmp/wt");
  upsertTaskWorktree("repo-2", "/tmp/wt");

  const taskWorktrees = loadMetadata().taskWorktrees;
  assert.equal(taskWorktrees.length, 1);
  assert.equal(taskWorktrees[0].repoId, "repo-2");
  assert.equal(taskWorktrees[0].worktreePath, "/tmp/wt");
});

test("attachPrimarySessionByPath は既存 primary を残して末尾へ追加し新形式で書く", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt",
        primarySession: { provider: "codex", agentSessionId: "original" },
      },
    ],
  });

  attachPrimarySessionByPath("/tmp/wt", { provider: "claude", agentSessionId: "abc" });

  assert.deepEqual(loadMetadata().taskWorktrees[0].primarySessions, [
    { provider: "codex", agentSessionId: "original" },
    { provider: "claude", agentSessionId: "abc" },
  ]);
  const written = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  assert.equal("primarySession" in written.taskWorktrees[0], false);
  assert.deepEqual(written.taskWorktrees[0].primarySessions, [
    { provider: "codex", agentSessionId: "original" },
    { provider: "claude", agentSessionId: "abc" },
  ]);
});

test("attachPrimarySessionByPath は同じ provider session を二重追加しない", () => {
  seed({
    repos: [],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt",
        primarySessions: [{ provider: "claude", agentSessionId: "abc" }],
      },
    ],
  });

  attachPrimarySessionByPath("/tmp/wt", { provider: "claude", agentSessionId: "abc" });

  assert.deepEqual(loadMetadata().taskWorktrees[0].primarySessions, [
    { provider: "claude", agentSessionId: "abc" },
  ]);
});

test("attachPrimarySessionByPath は同じ provider session を別の worktree から外す", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-a",
        primarySessions: [
          { provider: "codex", agentSessionId: "keep-a" },
          { provider: "claude", agentSessionId: "abc" },
        ],
      },
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-b",
        primarySessions: [{ provider: "devin", agentSessionId: "keep-b" }],
      },
    ],
  });

  attachPrimarySessionByPath("/tmp/wt-b", { provider: "claude", agentSessionId: "abc" });

  const taskWorktrees = loadMetadata().taskWorktrees;
  const a = taskWorktrees.find((entry) => entry.worktreePath === "/tmp/wt-a");
  const b = taskWorktrees.find((entry) => entry.worktreePath === "/tmp/wt-b");
  assert.deepEqual(a?.primarySessions, [{ provider: "codex", agentSessionId: "keep-a" }]);
  assert.deepEqual(b?.primarySessions, [
    { provider: "devin", agentSessionId: "keep-b" },
    { provider: "claude", agentSessionId: "abc" },
  ]);
});

test("attachPrimarySessionByPath は対象 path が無ければ何もしない", () => {
  seed({ repos: [], taskWorktrees: [] });
  attachPrimarySessionByPath("/tmp/missing", { provider: "claude", agentSessionId: "abc" });
  assert.deepEqual(loadMetadata().taskWorktrees, []);
});

test("detachPrimarySessionByPath は一致する primary だけを外す", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-a",
        primarySessions: [
          { provider: "claude", agentSessionId: "abc" },
          { provider: "codex", agentSessionId: "keep" },
        ],
      },
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-b",
        primarySessions: [{ provider: "claude", agentSessionId: "def" }],
      },
    ],
  });

  detachPrimarySessionByPath("/tmp/wt-a", { provider: "claude", agentSessionId: "abc" });

  const taskWorktrees = loadMetadata().taskWorktrees;
  const a = taskWorktrees.find((entry) => entry.worktreePath === "/tmp/wt-a");
  const b = taskWorktrees.find((entry) => entry.worktreePath === "/tmp/wt-b");
  // strong link だけが消え、task worktree の record 自体は残る
  assert.deepEqual(a?.primarySessions, [{ provider: "codex", agentSessionId: "keep" }]);
  assert.deepEqual(b?.primarySessions, [{ provider: "claude", agentSessionId: "def" }]);
});

test("detachPrimarySessionByPath は provider や session id が違えば外さない", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt",
        primarySessions: [{ provider: "claude", agentSessionId: "abc" }],
      },
    ],
  });

  detachPrimarySessionByPath("/tmp/wt", { provider: "codex", agentSessionId: "abc" });
  detachPrimarySessionByPath("/tmp/wt", { provider: "claude", agentSessionId: "other" });

  assert.deepEqual(loadMetadata().taskWorktrees[0].primarySessions, [
    { provider: "claude", agentSessionId: "abc" },
  ]);
});

test("savePrimarySessionOrder は送られた key の順に primary session を書く", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-a",
        primarySessions: [
          { provider: "claude", agentSessionId: "abc" },
          { provider: "codex", agentSessionId: "def" },
        ],
      },
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-b",
        primarySessions: [{ provider: "claude", agentSessionId: "ghi" }],
      },
    ],
  });

  const saved = savePrimarySessionOrder("/tmp/wt-a", [
    toSessionKey("codex", "def"),
    toSessionKey("claude", "abc"),
  ]);

  assert.equal(saved, true);
  const taskWorktrees = loadMetadata().taskWorktrees;
  assert.deepEqual(taskWorktrees[0].primarySessions, [
    { provider: "codex", agentSessionId: "def" },
    { provider: "claude", agentSessionId: "abc" },
  ]);
  // 並び替えは worktree をまたがない。
  assert.deepEqual(taskWorktrees[1].primarySessions, [
    { provider: "claude", agentSessionId: "ghi" },
  ]);
});

test("savePrimarySessionOrder は顔ぶれが違うなら何も書かない", () => {
  const primarySessions = [
    { provider: "claude", agentSessionId: "abc" },
    { provider: "codex", agentSessionId: "def" },
  ];
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [{ repoId: "repo-1", worktreePath: "/tmp/wt", primarySessions }],
  });

  // ドラッグ中に detach された古い一覧からの並び。
  assert.equal(savePrimarySessionOrder("/tmp/wt", [toSessionKey("codex", "def")]), false);
  // ドラッグ中に attach された古い一覧からの並び。
  assert.equal(
    savePrimarySessionOrder("/tmp/wt", [
      toSessionKey("codex", "def"),
      toSessionKey("claude", "abc"),
      toSessionKey("claude", "ghi"),
    ]),
    false,
  );
  assert.deepEqual(loadMetadata().taskWorktrees[0].primarySessions, primarySessions);
});

test("savePrimarySessionOrder は非対応 provider を残したまま対応済みだけを並び替える", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      {
        repoId: "repo-1",
        worktreePath: "/tmp/wt-a",
        primarySessions: [
          { provider: "claude", agentSessionId: "abc" },
          { provider: "kimi", agentSessionId: "legacy-1" },
          { provider: "codex", agentSessionId: "def" },
        ],
      },
    ],
  });

  const saved = savePrimarySessionOrder("/tmp/wt-a", [
    toSessionKey("codex", "def"),
    toSessionKey("claude", "abc"),
  ]);

  assert.equal(saved, true);
  assert.deepEqual(loadMetadata().taskWorktrees[0].primarySessions, [
    { provider: "codex", agentSessionId: "def" },
    { provider: "claude", agentSessionId: "abc" },
    { provider: "kimi", agentSessionId: "legacy-1" },
  ]);
});

test("savePrimarySessionOrder は知らない worktree なら何も書かない", () => {
  const taskWorktrees = [
    {
      repoId: "repo-1",
      worktreePath: "/tmp/wt",
      primarySessions: [{ provider: "claude", agentSessionId: "abc" }],
    },
  ];
  seed({ repos: [{ id: "repo-1", repoPath: "/tmp/repo" }], taskWorktrees });

  assert.equal(savePrimarySessionOrder("/tmp/other", [toSessionKey("claude", "abc")]), false);
  assert.deepEqual(loadMetadata().taskWorktrees, taskWorktrees);
});

test("removeTaskWorktreeByPath は対象だけ削除する", () => {
  seed({
    repos: [{ id: "repo-1", repoPath: "/tmp/repo" }],
    taskWorktrees: [
      { repoId: "repo-1", worktreePath: "/tmp/wt-a" },
      { repoId: "repo-1", worktreePath: "/tmp/wt-b" },
    ],
  });

  removeTaskWorktreeByPath("/tmp/wt-a");

  const taskWorktrees = loadMetadata().taskWorktrees;
  assert.equal(taskWorktrees.length, 1);
  assert.equal(taskWorktrees[0].worktreePath, "/tmp/wt-b");
});
