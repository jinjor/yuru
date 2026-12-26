import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-review-state-"));
const yuruHome = path.join(testRoot, "yuru-home");
process.env.YURU_HOME = yuruHome;

const { loadRawDiff } = await import("../../../../src/main/infra/git/diff.ts");
const { resolveGitBaseBranch } = await import("../../../../src/main/services/changes/base.ts");
const { loadCommittedChanges } = await import("../../../../src/main/services/changes/committed.ts");
const { loadGitPathStates } = await import("../../../../src/main/services/changes/path-states.ts");
const { buildChangeFiles } = await import("../../../../src/main/services/changes/change-files.ts");
const { readDiffBuffers, resolveDiffSources } =
  await import("../../../../src/main/services/changes/diff-source.ts");
const { removeFileReviews, setFileReview } =
  await import("../../../../src/main/services/review/store.ts");
const {
  computeReviewState,
  layerForScope,
  normalizeWorktreeFilePaths,
  resolveReviewTargets,
  saveFileReviewRecords,
  toFileReviewState,
} = await import("../../../../src/main/services/review/review-state.ts");

async function getReviewState(dir: string) {
  const [pathStates, committed] = await Promise.all([
    loadGitPathStates(dir),
    loadCommittedChanges(dir),
  ]);
  const gitState = {
    pathStates,
    ...buildChangeFiles(pathStates),
    committedChanges: committed.committedChanges,
  };
  const review = await computeReviewState({
    worktreePath: dir,
    gitState,
    base: committed.base,
    committedEntries: committed.entries,
    headSha: null,
  });
  if (committed.committedChanges.kind === "no-base") {
    assert.equal(review, null);
    return { kind: "no-base" as const };
  }
  assert.ok(review !== null);
  // Staged・Unstaged に並ぶファイルごとに、それぞれの段で Reviewed 済みか。
  const workingPaths = [
    ...new Set([...gitState.stagedFiles, ...gitState.unstagedFiles].map((file) => file.path)),
  ];
  return {
    kind: "ready" as const,
    baseBranch: committed.committedChanges.baseBranch,
    committedFiles: committed.committedChanges.files.map((file) => ({
      ...file,
      reviewed: review.committed.includes(file.path),
    })),
    workingChecks: workingPaths.map((filePath) => ({
      path: filePath,
      stagedReviewed: review.staged.includes(filePath),
      unstagedReviewed: review.unstaged.includes(filePath),
    })),
  };
}

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

// レビューの基準が決まっている状態。決まっていなければテストを落とす。
async function getReadyState(dir: string) {
  const state = await getReviewState(dir);
  assert.ok(state.kind === "ready");
  return state;
}

function git(args: string[], cwd: string) {
  execFileSync("git", args, { cwd, env: cleanGitEnv(), stdio: "ignore" });
}

function makeRepo(name: string, defaultBranch = "main"): string {
  const dir = path.join(testRoot, `${name}-${Date.now()}-${Math.random()}`);
  fs.mkdirSync(dir, { recursive: true });
  git(["init", "-b", defaultBranch], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "base\n");
  commitAll(dir, "base");
  git(["update-ref", `refs/remotes/origin/${defaultBranch}`, "HEAD"], dir);
  git(["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${defaultBranch}`], dir);
  return dir;
}

function commitAll(dir: string, message: string): void {
  git(["add", "."], dir);
  git(["-c", "commit.gpgsign=false", "commit", "-m", message], dir);
}

type Layer = "head" | "index" | "worktree";

function scopeForLayer(layer: Layer) {
  return layer === "head" ? "committed" : layer === "index" ? "staged" : "unstaged";
}

async function setFileReviewed(
  dir: string,
  filePath: string,
  scope: "committed" | "staged" | "unstaged" | null,
  reviewed: boolean,
) {
  if (!reviewed) {
    setFileReview(dir, filePath, null);
    return;
  }
  const base = await resolveGitBaseBranch(dir);
  if (!base) {
    throw new Error("Base branch is unknown.");
  }
  const diffLayer = layerForScope(scope);
  const [sources, rawDiff] = await Promise.all([
    resolveDiffSources(dir, filePath, scope, base),
    loadRawDiff(dir, base.mergeBase, diffLayer),
  ]);
  const buffers = await readDiffBuffers(dir, sources);
  saveFileReviewRecords(dir, [{ filePath, layer: diffLayer, buffers }], new Map([[diffLayer, rawDiff]]));
}

async function setCurrentFileReviewed(
  dir: string,
  filePath: string,
  layer: Layer,
  reviewed = true,
) {
  await setFileReviewed(dir, filePath, scopeForLayer(layer), reviewed);
}

afterAll(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

test("stacked branch も main からの全差分として Committed のレビューを導出する", async () => {
  const dir = makeRepo("stacked-from-main");
  git(["switch", "-c", "parent"], dir);
  fs.writeFileSync(path.join(dir, "parent.txt"), "parent\n");
  commitAll(dir, "parent");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "feature v1\n");
  commitAll(dir, "feature");

  let state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "main");
  assert.deepEqual(
    state.committedFiles
      .map((file) => ({ path: file.path, reviewed: file.reviewed }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    [
      { path: "app.txt", reviewed: false },
      { path: "parent.txt", reviewed: false },
    ],
  );

  await setCurrentFileReviewed(dir, "app.txt", "head");
  state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles.find((file) => file.path === "app.txt")?.reviewed, true);

  fs.writeFileSync(path.join(dir, "app.txt"), "feature v2\n");
  state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles.find((file) => file.path === "app.txt")?.reviewed, true);
  assert.deepEqual(state.workingChecks, [
    { path: "app.txt", stagedReviewed: true, unstagedReviewed: false },
  ]);

  await setCurrentFileReviewed(dir, "app.txt", "worktree");
  state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles.find((file) => file.path === "app.txt")?.reviewed, false);
  assert.equal(state.workingChecks[0].unstagedReviewed, true);

  commitAll(dir, "feature v2");
  state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles.find((file) => file.path === "app.txt")?.reviewed, true);
  assert.deepEqual(state.workingChecks, []);
});

test("index でレビューした内容は commit 後の Committed 行へ引き継がれる", async () => {
  const dir = makeRepo("staged-transfer");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "staged\n");
  git(["add", "app.txt"], dir);

  await setCurrentFileReviewed(dir, "app.txt", "index");
  let state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.deepEqual(state.workingChecks, [
    { path: "app.txt", stagedReviewed: true, unstagedReviewed: true },
  ]);

  commitAll(dir, "feature");
  state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles[0].reviewed, true);
});

test("scope なしの合算 diff は worktree の内容を承認する", async () => {
  const dir = makeRepo("combined-worktree-review");
  fs.writeFileSync(path.join(dir, "app.txt"), "staged\n");
  git(["add", "app.txt"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "worktree\n");

  await setFileReviewed(dir, "app.txt", null, true);

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  // 承認したのは worktree の内容なので、index にある別の内容は未レビューのまま。
  assert.deepEqual(state.workingChecks, [
    { path: "app.txt", stagedReviewed: false, unstagedReviewed: true },
  ]);
});

test("scope ごとに、その層にある内容が承認される", async () => {
  const dir = makeRepo("layer-fingerprint");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "head\n");
  commitAll(dir, "head");
  fs.writeFileSync(path.join(dir, "app.txt"), "index\n");
  git(["add", "app.txt"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "worktree\n");

  await setFileReviewed(dir, "app.txt", "committed", true);
  let state = await getReadyState(dir);
  assert.equal(state.committedFiles[0].reviewed, true);
  assert.deepEqual(state.workingChecks, [
    { path: "app.txt", stagedReviewed: false, unstagedReviewed: false },
  ]);

  await setFileReviewed(dir, "app.txt", "staged", true);
  state = await getReadyState(dir);
  assert.equal(state.committedFiles[0].reviewed, false);
  assert.deepEqual(state.workingChecks, [
    { path: "app.txt", stagedReviewed: true, unstagedReviewed: false },
  ]);

  await setFileReviewed(dir, "app.txt", "unstaged", true);
  state = await getReadyState(dir);
  assert.equal(state.committedFiles[0].reviewed, false);
  assert.deepEqual(state.workingChecks, [
    { path: "app.txt", stagedReviewed: false, unstagedReviewed: true },
  ]);
});

test("untracked file の worktree 内容も Git blob OID として commit 後へ引き継がれる", async () => {
  const dir = makeRepo("untracked-transfer");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "new.txt"), "new file\n");

  await setCurrentFileReviewed(dir, "new.txt", "worktree");
  let state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(
    state.workingChecks.find((check) => check.path === "new.txt")?.unstagedReviewed,
    true,
  );

  commitAll(dir, "add file");
  state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.deepEqual(
    state.committedFiles.map((file) => ({
      path: file.path,
      status: file.status,
      reviewed: file.reviewed,
    })),
    [{ path: "new.txt", status: "A", reviewed: true }],
  );
});

test("rename は移動先 path を key にしつつ fork 元 blob を fingerprint に使う", async () => {
  const dir = makeRepo("rename");
  git(["switch", "-c", "feature"], dir);
  git(["mv", "app.txt", "renamed.txt"], dir);
  commitAll(dir, "rename");

  await setCurrentFileReviewed(dir, "renamed.txt", "head");
  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.deepEqual(
    state.committedFiles.map((file) => ({
      path: file.path,
      status: file.status,
      reviewed: file.reviewed,
    })),
    [{ path: "renamed.txt", status: "R", reviewed: true }],
  );

  const store = JSON.parse(fs.readFileSync(path.join(yuruHome, "file-reviews.json"), "utf8"));
  assert.deepEqual(Object.keys(store.worktrees[path.resolve(dir)]), ["renamed.txt"]);

  removeFileReviews(dir);
  const removedStore = JSON.parse(
    fs.readFileSync(path.join(yuruHome, "file-reviews.json"), "utf8"),
  );
  assert.equal(removedStore.worktrees[path.resolve(dir)], undefined);
});

test("staged rename のレビューは commit 後の destination path へ引き継がれる", async () => {
  const dir = makeRepo("staged-rename-transfer");
  git(["switch", "-c", "feature"], dir);
  git(["mv", "app.txt", "renamed.txt"], dir);

  await setFileReviewed(dir, "renamed.txt", "staged", true);
  commitAll(dir, "rename");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.deepEqual(
    state.committedFiles.map((file) => ({
      path: file.path,
      status: file.status,
      reviewed: file.reviewed,
    })),
    [{ path: "renamed.txt", status: "R", reviewed: true }],
  );
});

test("main 自身も from main で空の Committed を返す", async () => {
  const dir = makeRepo("main");
  assert.deepEqual(await getReviewState(dir), {
    kind: "ready",
    baseBranch: "main",
    committedFiles: [],
    workingChecks: [],
  });
});

test("default branch が master の repository は from master にする", async () => {
  const dir = makeRepo("master-default", "master");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "master");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("origin/HEAD が無くても local main を基準にする", async () => {
  const dir = makeRepo("no-origin-head");
  git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"], dir);
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "main");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("他の local branch が同じ commit を指していても main を表示する", async () => {
  const dir = makeRepo("ignore-other-branches");
  git(["branch", "aaa-sibling"], dir);
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "main");
});

test("default branch が local に無くても origin/main があれば origin/main を基準にする", async () => {
  const dir = makeRepo("remote-default");
  git(["switch", "-c", "feature"], dir);
  git(["branch", "-D", "main"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "origin/main");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("default branch が local にも origin にも無ければ no-base を返す", async () => {
  const dir = makeRepo("no-default-anywhere");
  git(["switch", "-c", "feature"], dir);
  git(["branch", "-D", "main"], dir);
  git(["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"], dir);
  git(["update-ref", "-d", "refs/remotes/origin/main"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.deepEqual(state, { kind: "no-base" });
});

test("origin/main が local main より新しいときは origin/main を基準にする", async () => {
  const dir = makeRepo("remote-ahead");
  git(["switch", "--detach"], dir);
  fs.writeFileSync(path.join(dir, "base-only.txt"), "remote base\n");
  commitAll(dir, "remote base");
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "origin/main");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("local main が古いまま feature に origin/main を merge しても自分の変更だけが出る", async () => {
  const dir = makeRepo("merge-origin-main");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  git(["switch", "--detach", "main"], dir);
  fs.writeFileSync(path.join(dir, "upstream.txt"), "upstream\n");
  commitAll(dir, "upstream");
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);

  git(["switch", "feature"], dir);
  git(["merge", "--no-ff", "refs/remotes/origin/main", "-m", "merge origin/main"], dir);

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "origin/main");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("local main が origin/main より新しいときは local main を基準にする", async () => {
  const dir = makeRepo("local-ahead");
  fs.writeFileSync(path.join(dir, "local-main.txt"), "unpushed main\n");
  commitAll(dir, "local main commit");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "main");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("local main と origin/main が分岐しているときは HEAD に近い merge-base を基準にする", async () => {
  const dir = makeRepo("diverged-main");
  fs.writeFileSync(path.join(dir, "local-only.txt"), "local\n");
  commitAll(dir, "local only");

  git(["switch", "--detach", "refs/remotes/origin/main"], dir);
  fs.writeFileSync(path.join(dir, "remote-only.txt"), "remote\n");
  commitAll(dir, "remote only");
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], dir);

  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "origin/main");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("origin/HEAD が develop を指すときは main より develop を優先する", async () => {
  const dir = makeRepo("origin-head-develop", "develop");
  git(["branch", "main"], dir);
  git(["switch", "--detach"], dir);
  fs.writeFileSync(path.join(dir, "develop-only.txt"), "develop\n");
  commitAll(dir, "develop update");
  git(["update-ref", "refs/remotes/origin/develop", "HEAD"], dir);
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  commitAll(dir, "feature");

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "origin/develop");
  assert.deepEqual(
    state.committedFiles.map((file) => file.path),
    ["feature.txt"],
  );
});

test("複数 branch を merge した HEAD も main からの差分として扱う", async () => {
  const dir = makeRepo("merged-branches");
  git(["switch", "-c", "left"], dir);
  fs.writeFileSync(path.join(dir, "left.txt"), "left\n");
  commitAll(dir, "left");
  git(["switch", "main"], dir);
  git(["switch", "-c", "right"], dir);
  fs.writeFileSync(path.join(dir, "right.txt"), "right\n");
  commitAll(dir, "right");
  git(["switch", "-c", "feature", "left"], dir);
  git(["merge", "--no-ff", "right", "-m", "merge"], dir);

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.baseBranch, "main");
  assert.deepEqual(state.committedFiles.map((file) => file.path).sort(), ["left.txt", "right.txt"]);
});

test("rebase しても fork 元で対象 file の blob が変わらなければレビューは残る", async () => {
  const dir = makeRepo("rebase-stable-base");
  git(["switch", "-c", "feature"], dir);
  fs.writeFileSync(path.join(dir, "app.txt"), "feature\n");
  commitAll(dir, "feature");
  await setCurrentFileReviewed(dir, "app.txt", "head");

  git(["switch", "main"], dir);
  fs.writeFileSync(path.join(dir, "upstream.txt"), "upstream\n");
  commitAll(dir, "upstream");
  git(["switch", "feature"], dir);
  git(["rebase", "main"], dir);

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles.find((file) => file.path === "app.txt")?.reviewed, true);
});

test("rebase で fork 元の対象 file が変わればレビューは外れる", async () => {
  const dir = makeRepo("rebase-changed-base");
  const baseLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  fs.writeFileSync(path.join(dir, "app.txt"), `${baseLines.join("\n")}\n`);
  commitAll(dir, "multi-line base");

  git(["switch", "-c", "feature"], dir);
  const featureLines = [...baseLines];
  featureLines[17] = "feature line";
  fs.writeFileSync(path.join(dir, "app.txt"), `${featureLines.join("\n")}\n`);
  commitAll(dir, "feature");
  await setCurrentFileReviewed(dir, "app.txt", "head");

  git(["switch", "main"], dir);
  const upstreamLines = [...baseLines];
  upstreamLines[1] = "upstream line";
  fs.writeFileSync(path.join(dir, "app.txt"), `${upstreamLines.join("\n")}\n`);
  commitAll(dir, "upstream");
  git(["switch", "feature"], dir);
  git(["rebase", "main"], dir);

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.equal(state.committedFiles.find((file) => file.path === "app.txt")?.reviewed, false);
});

test("toFileReviewState は、開いた scope の Changes の行から行数と Reviewed を引く", () => {
  const pathStates = [
    {
      path: "both.ts",
      indexStatus: "M",
      worktreeStatus: "M",
      conflicted: false,
      ignored: false,
      stagedLineStat: { added: 1, deleted: 0 },
      unstagedLineStat: { added: 2, deleted: 0 },
      combinedLineStat: { added: 3, deleted: 0 },
    },
    {
      path: "conflict.ts",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: true,
      ignored: false,
      conflictLineStat: { added: 4, deleted: 0 },
    },
  ];
  const gitState = {
    pathStates,
    ...buildChangeFiles(pathStates),
    committedChanges: {
      kind: "ready" as const,
      baseBranch: "main",
      files: [{ path: "both.ts", status: "M", lineStat: { added: 5, deleted: 0 } }],
    },
  };
  const reviewState = { committed: ["both.ts"], staged: [], unstaged: ["both.ts"] };

  assert.deepEqual(toFileReviewState(gitState, reviewState, "both.ts", "committed"), {
    baseBranch: "main",
    lineStat: { added: 5, deleted: 0 },
    reviewable: true,
    reviewed: true,
  });
  assert.deepEqual(toFileReviewState(gitState, reviewState, "both.ts", "staged"), {
    lineStat: { added: 1, deleted: 0 },
    reviewable: true,
    reviewed: false,
  });
  // scope なしは合算の行数を出し、unstaged と同じ記録で Reviewed を判定する。
  assert.deepEqual(toFileReviewState(gitState, reviewState, "both.ts", null), {
    lineStat: { added: 3, deleted: 0 },
    reviewable: true,
    reviewed: true,
  });
  // コンフリクト中のファイルは Reviewed を付けられない。
  assert.deepEqual(toFileReviewState(gitState, reviewState, "conflict.ts", null), {
    lineStat: { added: 4, deleted: 0 },
    reviewable: false,
    reviewed: false,
  });
  // その scope に差分がなければ、チェックを出さない。
  assert.equal(
    toFileReviewState(gitState, reviewState, "conflict.ts", "unstaged").reviewable,
    false,
  );
  // base branch が不明なら、Reviewed 済みかは分からない。
  assert.equal(toFileReviewState(gitState, null, "both.ts", "staged").reviewed, null);
});

test("repo の下に作った worktree (未追跡の入れ子のリポジトリ) があってもレビューの状態を出せる", async () => {
  const dir = makeRepo("nested-worktree");
  git(["worktree", "add", "-b", "nested", path.join(dir, ".yuru", "worktrees", "nested")], dir);

  const state = await getReviewState(dir);
  assert.equal(state.kind, "ready");
  assert.deepEqual(
    state.workingChecks.map((check) => check.path),
    [".yuru/worktrees/nested"],
  );
});

test("normalizeWorktreeFilePaths は worktree 内の相対・絶対パスを正規化し、外を指すパスを拒否する", () => {
  const root = path.resolve(testRoot, "normalize-wt");

  assert.deepEqual(
    normalizeWorktreeFilePaths(root, [
      "./test/a.test.ts",
      path.join(root, "test", "b.test.ts"),
      "test/a.test.ts",
    ]),
    {
      ok: true,
      paths: ["test/a.test.ts", "test/b.test.ts"],
    },
  );

  for (const outside of [".", "../outside.ts", path.resolve(testRoot, "other/file.ts")]) {
    assert.deepEqual(normalizeWorktreeFilePaths(root, [outside]), {
      ok: false,
      outsidePath: outside,
    });
  }
});

test("resolveReviewTargets は各ファイルの具体的な scope を解決し、更新できないものを理由付きで返す", () => {
  const pathStates = [
    { path: "unstaged.ts", indexStatus: "", worktreeStatus: "M", conflicted: false, ignored: false },
    { path: "staged.ts", indexStatus: "M", worktreeStatus: "", conflicted: false, ignored: false },
    { path: "both.ts", indexStatus: "M", worktreeStatus: "M", conflicted: false, ignored: false },
    { path: "conflict.ts", indexStatus: "", worktreeStatus: "", conflicted: true, ignored: false },
  ];
  const gitState = {
    pathStates,
    ...buildChangeFiles(pathStates),
    committedChanges: {
      kind: "ready" as const,
      baseBranch: "main",
      files: [
        { path: "committed.ts", status: "M" },
        { path: "staged.ts", status: "M" },
      ],
    },
  };

  assert.deepEqual(
    resolveReviewTargets(gitState, ["unstaged.ts", "staged.ts", "both.ts", "committed.ts"]),
    {
      ok: true,
      targets: [
        { filePath: "unstaged.ts", scope: "unstaged" },
        { filePath: "staged.ts", scope: "staged" },
        { filePath: "both.ts", scope: "unstaged" },
        { filePath: "committed.ts", scope: "committed" },
      ],
    },
  );
  assert.deepEqual(resolveReviewTargets(gitState, ["committed.ts"], "committed"), {
    ok: true,
    targets: [{ filePath: "committed.ts", scope: "committed" }],
  });
  assert.deepEqual(resolveReviewTargets(gitState, ["staged.ts"], "staged"), {
    ok: true,
    targets: [{ filePath: "staged.ts", scope: "staged" }],
  });
  assert.deepEqual(resolveReviewTargets(gitState, ["unstaged.ts"], "unstaged"), {
    ok: true,
    targets: [{ filePath: "unstaged.ts", scope: "unstaged" }],
  });

  assert.deepEqual(resolveReviewTargets(gitState, ["clean.ts", "conflict.ts"]), {
    ok: false,
    unreviewable: [
      { filePath: "clean.ts", reason: "no-changes" },
      { filePath: "conflict.ts", reason: "conflicted" },
    ],
  });
  assert.deepEqual(resolveReviewTargets(gitState, ["unstaged.ts"], "staged"), {
    ok: false,
    unreviewable: [{ filePath: "unstaged.ts", reason: "no-changes" }],
  });
  assert.deepEqual(resolveReviewTargets(gitState, ["unstaged.ts"], "committed"), {
    ok: false,
    unreviewable: [{ filePath: "unstaged.ts", reason: "no-changes" }],
  });
});
