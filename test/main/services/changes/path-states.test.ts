import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { loadGitPathStates } from "../../../../src/main/services/changes/path-states.ts";

test("両方の層に変更がある場合の合算行数は、HEAD と作業ツリーを比較する", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-combined-stats-"));
  t.onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "original\n");
  git("add", ".");
  git("commit", "-m", "initial");
  fs.writeFileSync(file, "staged\n");
  git("add", ".");
  fs.writeFileSync(file, "original\n");
  let [state] = await loadGitPathStates(cwd);
  assert.deepEqual(state.stagedLineStat, { added: 1, deleted: 1 });
  assert.deepEqual(state.unstagedLineStat, { added: 1, deleted: 1 });
  assert.equal(state.combinedLineStat, undefined);
  fs.writeFileSync(file, "current\nextra\n");
  [state] = await loadGitPathStates(cwd);
  assert.deepEqual(state.combinedLineStat, { added: 2, deleted: 1 });
});

test("初回 commit 前の staged + unstaged の合算行数は作業ツリーの行数になる", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-unborn-stats-"));
  t.onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init"], { cwd, stdio: "pipe" });
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "staged\n");
  execFileSync("git", ["add", "."], { cwd, stdio: "pipe" });
  fs.writeFileSync(file, "current\nextra\n");
  const [state] = await loadGitPathStates(cwd);
  assert.deepEqual(state.combinedLineStat, { added: 2, deleted: 0 });
});
