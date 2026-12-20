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

const { loadRepoMetadata, saveRepoMetadata } = await import("../../src/main/metadata.ts");
const { findRepoByPath, loadRepos, saveRepoOrder } =
  await import("../../src/main/services/repos/repo-metadata.ts");
const { loadRepoList } = await import("../../src/main/services/worktrees/repo-list.ts");
const { Repos } = await import("../../src/main/services/repos/repos.ts");
const { toWorktreeId } = await import("../../src/main/services/worktrees/worktree-identity.ts");

function reset() {
  fs.rmSync(metadataPath, { force: true });
}

function seed(metadata: unknown): void {
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));
}

function readSeeded(): unknown {
  return JSON.parse(fs.readFileSync(metadataPath, "utf8"));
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

test("loadRepoMetadata は repos 未定義でも空配列を返す", () => {
  seed({});
  assert.deepEqual(loadRepoMetadata(), []);
});

test("loadRepoMetadata は repoPath を正規化する", () => {
  seed({ repos: [{ id: "repo-1", repoPath: "/tmp/repo/sub/../" }] });
  assert.deepEqual(loadRepoMetadata(), [{ id: "repo-1", repoPath: "/tmp/repo" }]);
});

test("loadRepoMetadata は型違いの repos を弾く", () => {
  seed({ repos: {} });
  assert.throws(() => loadRepoMetadata(), /must be an array/);
  seed({ repos: [{ id: 1, repoPath: "/tmp/repo" }] });
  assert.throws(() => loadRepoMetadata(), /string id and repoPath/);
});

// metadata.json は v1 の Yuru と共有するので、v2 が知らない値を書き換えで消さない。
test("saveRepoMetadata は知らない top-level の値と repo の値を残す", () => {
  seed({
    repos: [
      { id: "repo-1", repoPath: "/tmp/repo-a", worktreeOrder: ["/tmp/repo-a/wt"] },
      { id: "repo-2", repoPath: "/tmp/repo-b" },
    ],
    taskWorktrees: [{ repoId: "repo-1", worktreePath: "/tmp/repo-a/wt" }],
  });

  saveRepoMetadata(() => ["repo-2", "repo-1"]);

  assert.deepEqual(readSeeded(), {
    repos: [
      { id: "repo-2", repoPath: "/tmp/repo-b" },
      { id: "repo-1", repoPath: "/tmp/repo-a", worktreeOrder: ["/tmp/repo-a/wt"] },
    ],
    taskWorktrees: [{ repoId: "repo-1", worktreePath: "/tmp/repo-a/wt" }],
  });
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

test("Repos.cleanupBroken は Git repo でなくなった repo を削除し、v1 の記録には触れない", async () => {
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
  assert.deepEqual(readSeeded(), {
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

  assert.deepEqual(readSeeded(), {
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

  assert.deepEqual(readSeeded(), {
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

  assert.deepEqual(loadRepoMetadata(), [{ id: "repo-1", repoPath: "/tmp/repo-a" }]);
});
