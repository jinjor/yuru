import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-batch-review-test-"));
const yuruHome = path.join(testRoot, "yuru-home");
process.env.YURU_HOME = yuruHome;

const { Changes } = await import("../../../../src/main/services/changes/changes.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Review } = await import("../../../../src/main/services/review/review.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

function git(args: string[], cwd: string) {
  execFileSync("git", args, { cwd, env: cleanGitEnv(), stdio: "ignore" });
}

function commitAll(dir: string, message: string): void {
  git(["add", "."], dir);
  git(["-c", "commit.gpgsign=false", "commit", "-m", message], dir);
}

function makeRepo(name: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(testRoot, `${name}-`)));
  git(["init", "-b", "main"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
  fs.writeFileSync(path.join(dir, "committed.test.ts"), "base\n");
  fs.writeFileSync(path.join(dir, "staged.test.ts"), "base\n");
  fs.writeFileSync(path.join(dir, "unstaged.test.ts"), "base\n");
  fs.writeFileSync(path.join(dir, "clean.ts"), "base\n");
  commitAll(dir, "base");
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
  git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], dir);
  return dir;
}

function createServices(repoPaths: string[]) {
  fs.mkdirSync(yuruHome, { recursive: true });
  fs.writeFileSync(
    path.join(yuruHome, "metadata.json"),
    `${JSON.stringify(
      {
        repos: repoPaths.map((repoPath, index) => ({
          id: `repo-${index + 1}`,
          repoPath,
          worktreeOrder: [],
        })),
        taskWorktrees: [],
      },
      null,
      2,
    )}\n`,
  );
  const errors = new Errors({ onNoticesChanged: () => {} });
  const repos = new Repos({ onRepoListChanged: async () => {} });
  const gitHub = new GitHub({ errors });
  const worktrees = new Worktrees(
    { onRepoListChanged: async () => {}, onPullRequestChanged: () => {} },
    { repos, gitHub, errors },
  );
  const changes = new Changes({ errors, worktrees });
  const changedWorktreeIds: string[] = [];
  const review = new Review(
    {
      onReviewStateChanged: async (worktreeId) => {
        changedWorktreeIds.push(worktreeId);
      },
    },
    { changes, worktrees, errors },
  );
  return { worktrees, review, changedWorktreeIds };
}

afterAll(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

test("markFilesReviewed と unmarkFilesReviewed は複数ファイルの最新状態をまとめて更新し冪等に動く", async () => {
  const repoDir = makeRepo("batch-latest");
  const worktreeDir = path.join(repoDir, ".yuru", "worktrees", "feature");
  git(["worktree", "add", "-b", "feature", worktreeDir], repoDir);

  fs.writeFileSync(path.join(worktreeDir, "committed.test.ts"), "committed\n");
  commitAll(worktreeDir, "committed change");
  fs.writeFileSync(path.join(worktreeDir, "staged.test.ts"), "staged\n");
  git(["add", "staged.test.ts"], worktreeDir);
  fs.writeFileSync(path.join(worktreeDir, "unstaged.test.ts"), "unstaged\n");
  fs.writeFileSync(path.join(worktreeDir, "untracked.test.ts"), "untracked\n");

  const { worktrees, review, changedWorktreeIds } = createServices([repoDir]);
  const worktreeId = await worktrees.findWorktreeId(worktreeDir);
  assert.ok(worktreeId);

  const marked = await review.markFilesReviewed({
    worktreePath: worktreeDir,
    paths: [
      "./committed.test.ts",
      path.join(worktreeDir, "staged.test.ts"),
      "unstaged.test.ts",
      "untracked.test.ts",
      "unstaged.test.ts",
    ],
  });
  assert.deepEqual(marked, {
    ok: true,
    data: {
      paths: ["committed.test.ts", "staged.test.ts", "unstaged.test.ts", "untracked.test.ts"],
    },
  });
  assert.deepEqual(changedWorktreeIds, [worktreeId]);

  let state = await review.getReviewState(worktreeId);
  assert.deepEqual(state, {
    committed: ["committed.test.ts"],
    staged: ["staged.test.ts"],
    unstaged: ["staged.test.ts", "unstaged.test.ts", "untracked.test.ts"],
  });

  // 2 回目の mark は冪等に成功し、状態は変わらない。
  assert.deepEqual(
    await review.markFilesReviewed({
      worktreePath: worktreeDir,
      paths: ["committed.test.ts"],
    }),
    { ok: true, data: { paths: ["committed.test.ts"] } },
  );

  // unmark で対象ファイルだけ外れ、2 回目の unmark も冪等に成功する。
  assert.deepEqual(
    await review.unmarkFilesReviewed({
      worktreePath: worktreeDir,
      paths: ["committed.test.ts", "untracked.test.ts"],
    }),
    { ok: true, data: { paths: ["committed.test.ts", "untracked.test.ts"] } },
  );
  assert.deepEqual(
    await review.unmarkFilesReviewed({
      worktreePath: worktreeDir,
      paths: ["committed.test.ts"],
    }),
    { ok: true, data: { paths: ["committed.test.ts"] } },
  );

  state = await review.getReviewState(worktreeId);
  assert.deepEqual(state, {
    committed: [],
    staged: ["staged.test.ts"],
    unstaged: ["staged.test.ts", "unstaged.test.ts"],
  });
});

test("markFilesReviewed の scope 指定は指定した層の内容だけを承認する", async () => {
  const repoDir = makeRepo("scoped");
  git(["switch", "-c", "feature"], repoDir);
  fs.writeFileSync(path.join(repoDir, "committed.test.ts"), "head\n");
  commitAll(repoDir, "head");
  fs.writeFileSync(path.join(repoDir, "committed.test.ts"), "index\n");
  git(["add", "committed.test.ts"], repoDir);
  fs.writeFileSync(path.join(repoDir, "committed.test.ts"), "worktree\n");

  const { worktrees, review } = createServices([repoDir]);
  const worktreeId = await worktrees.findWorktreeId(repoDir);
  assert.ok(worktreeId);

  assert.equal(
    (
      await review.markFilesReviewed({
        worktreePath: repoDir,
        paths: ["committed.test.ts"],
        scope: "committed",
      })
    ).ok,
    true,
  );
  assert.deepEqual(await review.getReviewState(worktreeId), {
    committed: ["committed.test.ts"],
    staged: [],
    unstaged: [],
  });

  assert.equal(
    (
      await review.markFilesReviewed({
        worktreePath: repoDir,
        paths: ["committed.test.ts"],
        scope: "staged",
      })
    ).ok,
    true,
  );
  assert.deepEqual(await review.getReviewState(worktreeId), {
    committed: [],
    staged: ["committed.test.ts"],
    unstaged: [],
  });

  assert.equal(
    (
      await review.markFilesReviewed({
        worktreePath: repoDir,
        paths: ["committed.test.ts"],
        scope: "unstaged",
      })
    ).ok,
    true,
  );
  assert.deepEqual(await review.getReviewState(worktreeId), {
    committed: [],
    staged: [],
    unstaged: ["committed.test.ts"],
  });
});

test("markFilesReviewed / unmarkFilesReviewed は対象外ファイルが混ざると何も更新せずエラーを返す", async () => {
  const repoDir = makeRepo("reject-invalid");
  git(["switch", "-c", "feature"], repoDir);
  fs.writeFileSync(path.join(repoDir, "unstaged.test.ts"), "edited\n");

  const { worktrees, review } = createServices([repoDir]);
  const worktreeId = await worktrees.findWorktreeId(repoDir);
  assert.ok(worktreeId);

  const unregistered = await review.markFilesReviewed({
    worktreePath: path.join(testRoot, "missing-wt"),
    paths: ["unstaged.test.ts"],
  });
  assert.equal(unregistered.ok, false);

  const outside = await review.markFilesReviewed({
    worktreePath: repoDir,
    paths: ["unstaged.test.ts", "../outside.ts"],
  });
  assert.equal(outside.ok, false);

  const unchanged = await review.markFilesReviewed({
    worktreePath: repoDir,
    paths: ["unstaged.test.ts", "clean.ts"],
  });
  assert.deepEqual(unchanged, {
    ok: false,
    error: { message: '"clean.ts" has no reviewable changes.' },
  });

  const wrongScope = await review.markFilesReviewed({
    worktreePath: repoDir,
    paths: ["unstaged.test.ts"],
    scope: "staged",
  });
  assert.deepEqual(wrongScope, {
    ok: false,
    error: { message: '"unstaged.test.ts" has no changes in scope "staged".' },
  });

  // 失敗時に有効だったファイルへ部分適用されていない。
  assert.deepEqual(await review.getReviewState(worktreeId), {
    committed: [],
    staged: [],
    unstaged: [],
  });

  // unmark も変更のないファイルが混ざると拒否し、既存の reviewed を消さない。
  assert.equal(
    (
      await review.markFilesReviewed({
        worktreePath: repoDir,
        paths: ["unstaged.test.ts"],
      })
    ).ok,
    true,
  );
  const unmarkInvalid = await review.unmarkFilesReviewed({
    worktreePath: repoDir,
    paths: ["unstaged.test.ts", "clean.ts"],
  });
  assert.deepEqual(unmarkInvalid, {
    ok: false,
    error: { message: '"clean.ts" has no reviewable changes.' },
  });
  assert.deepEqual(await review.getReviewState(worktreeId), {
    committed: [],
    staged: [],
    unstaged: ["unstaged.test.ts"],
  });
});

test("markFilesReviewed はコンフリクト中や base branch 不明のファイルでエラーを返す", async () => {
  const repoDir = makeRepo("conflict-and-no-base");
  git(["switch", "-c", "feature"], repoDir);
  fs.writeFileSync(path.join(repoDir, "unstaged.test.ts"), "feature\n");
  commitAll(repoDir, "feature");

  git(["switch", "main"], repoDir);
  fs.writeFileSync(path.join(repoDir, "unstaged.test.ts"), "main\n");
  commitAll(repoDir, "main");
  git(["switch", "feature"], repoDir);
  assert.throws(() => git(["merge", "main"], repoDir));

  const { review } = createServices([repoDir]);
  const conflicted = await review.markFilesReviewed({
    worktreePath: repoDir,
    paths: ["unstaged.test.ts"],
  });
  assert.deepEqual(conflicted, {
    ok: false,
    error: { message: '"unstaged.test.ts" has merge conflicts and cannot be updated.' },
  });

  // マージを戻して base branch を消した状態にする。
  git(["merge", "--abort"], repoDir);
  git(["branch", "-D", "main"], repoDir);
  git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"], repoDir);
  git(["update-ref", "-d", "refs/remotes/origin/main"], repoDir);

  const noBase = await review.markFilesReviewed({
    worktreePath: repoDir,
    paths: ["unstaged.test.ts"],
  });
  assert.deepEqual(noBase, {
    ok: false,
    error: { message: "Base branch is unknown." },
  });
});
