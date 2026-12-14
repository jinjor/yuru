#!/usr/bin/env node

// 自己レビューの関門。Claude Code の Stop フックが `check` を、self-review スキルが最後に `mark` を呼ぶ。
// mark した時点から src か test/e2e が変わっていれば、ターンの終わりに一度だけ止めて自己レビューを促す。
// 対象の worktree は Yuru が端末に渡す YURU_WORKTREE_PATH で決め、無ければカレントディレクトリを使う。

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REVIEWED_DIRECTORIES = ["src", "test/e2e"];
const STATE_FILE_NAME = "yuru-self-review.json";

function runGit(worktreePath, args, env = process.env) {
  return execFileSync("git", args, { cwd: worktreePath, encoding: "utf8", input: "", env }).trim();
}

// 存在しない revision は null。それ以外の git の失敗は投げる。
function resolveObject(worktreePath, revision) {
  const result = spawnSync("git", ["rev-parse", "-q", "--verify", revision], {
    cwd: worktreePath,
    encoding: "utf8",
  });
  if (result.status === 0) {
    return result.stdout.trim();
  }
  if (result.status === 1) {
    return null;
  }
  throw new Error(`git rev-parse ${revision} failed: ${result.stderr}`);
}

function gitPath(worktreePath, name) {
  return path.resolve(worktreePath, runGit(worktreePath, ["rev-parse", "--git-path", name]));
}

// 作業ツリーの今の姿（未追跡のファイルを含み、ignore されたものを除く）を tree として書き出す。
// 本物の index を写した一時 index を使うので、本物の index は変わらず、変わっていないファイルは読み直さない。
function snapshotWorkingTree(worktreePath) {
  const realIndex = gitPath(worktreePath, "index");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-self-review-"));
  const temporaryIndex = path.join(temporaryDirectory, "index");
  try {
    if (fs.existsSync(realIndex)) {
      fs.copyFileSync(realIndex, temporaryIndex);
      // git は index より新しい時刻のエントリだけ中身を読み直す。写しの時刻を元に戻さないと、
      // index を書いたのと同じ秒に同じサイズで変わったファイルを、変更なしと見なしてしまう。
      const { atime, mtime } = fs.statSync(realIndex);
      fs.utimesSync(temporaryIndex, atime, mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: temporaryIndex };
    runGit(worktreePath, ["add", "-A"], env);
    return runGit(worktreePath, ["write-tree"], env);
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

// 対象のディレクトリそれぞれの tree を並べたもの。どれかが変われば変わる。
function reviewedContentOf(worktreePath, tree) {
  return REVIEWED_DIRECTORIES.map(
    (directory) => resolveObject(worktreePath, `${tree}:${directory}`) ?? "-",
  ).join(" ");
}

function readState(statePath) {
  if (!fs.existsSync(statePath)) {
    return {};
  }
  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

function writeState(statePath, state) {
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

// 前回 mark した tree を基準にする。mark の後に HEAD が動いた（commit・rebase など）なら HEAD を基準にする。
function baselineTree(worktreePath, state, head) {
  if (state.head === head && state.reviewedTree) {
    const reviewedTree = resolveObject(worktreePath, `${state.reviewedTree}^{tree}`);
    if (reviewedTree) {
      return reviewedTree;
    }
  }
  if (head) {
    return resolveObject(worktreePath, `${head}^{tree}`);
  }
  return runGit(worktreePath, ["mktree"]);
}

function blockReason(worktreePath, baseline, current) {
  return [
    `前回の自己レビュー以降に ${REVIEWED_DIRECTORIES.join(" か ")} が変わっています。まとまった作業が終わったところなら、self-review スキルでこの変更を見直してください。`,
    `対象の差分: git -C "${worktreePath}" diff ${baseline} ${current} -- ${REVIEWED_DIRECTORIES.join(" ")}`,
    "ユーザーに判断を仰ぐために途中で止まっているだけなら、そう一言述べて終えてかまいません。同じ状態では二度止めません。",
  ].join("\n");
}

function check(worktreePath, hookInput) {
  if (hookInput.stop_hook_active) {
    return null;
  }
  const statePath = gitPath(worktreePath, STATE_FILE_NAME);
  const state = readState(statePath);
  const head = resolveObject(worktreePath, "HEAD");
  const current = snapshotWorkingTree(worktreePath);
  const currentReviewed = reviewedContentOf(worktreePath, current);
  const baseline = baselineTree(worktreePath, state, head);
  if (currentReviewed === reviewedContentOf(worktreePath, baseline)) {
    return null;
  }
  if (state.promptedReviewedContent === currentReviewed) {
    return null;
  }
  writeState(statePath, { ...state, promptedReviewedContent: currentReviewed });
  return { decision: "block", reason: blockReason(worktreePath, baseline, current) };
}

function mark(worktreePath) {
  const statePath = gitPath(worktreePath, STATE_FILE_NAME);
  const head = resolveObject(worktreePath, "HEAD");
  const current = snapshotWorkingTree(worktreePath);
  writeState(statePath, { head, reviewedTree: current, promptedReviewedContent: null });
  return current;
}

function resolveWorktreePath() {
  const start = process.env.YURU_WORKTREE_PATH || process.cwd();
  return runGit(start, ["rev-parse", "--show-toplevel"]);
}

const [command] = process.argv.slice(2);
if (command === "check") {
  const input = fs.readFileSync(0, "utf8");
  const result = check(resolveWorktreePath(), input.trim() ? JSON.parse(input) : {});
  if (result) {
    process.stdout.write(JSON.stringify(result));
  }
} else if (command === "mark") {
  const tree = mark(resolveWorktreePath());
  console.log(`self-review: ${tree} までをレビュー済みとして記録しました`);
} else {
  console.error("Usage: self-review-gate.mjs <check|mark>");
  process.exitCode = 1;
}
