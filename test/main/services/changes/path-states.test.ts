import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { loadGitPathStates } from "../../../../src/main/services/changes/path-states.ts";

test("staged と unstaged の両方に変更があっても層ごとの行数だけを返す", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-path-stats-"));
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
  fs.writeFileSync(file, "current\nextra\n");
  const [state] = await loadGitPathStates(cwd);
  assert.deepEqual(state.stagedLineStat, { added: 1, deleted: 1 });
  assert.deepEqual(state.unstagedLineStat, { added: 2, deleted: 1 });
  assert.equal(state.conflictLineStat, undefined);
});

test("コンフリクト中のファイルは HEAD と作業ツリーの行数を conflictLineStat に返す", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-conflict-stats-"));
  t.onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "base\n");
  git("add", ".");
  git("commit", "-m", "base");
  git("switch", "-c", "feature");
  fs.writeFileSync(file, "theirs\n");
  git("add", ".");
  git("commit", "-m", "theirs");
  git("switch", "main");
  fs.writeFileSync(file, "ours\n");
  git("add", ".");
  git("commit", "-m", "ours");
  try {
    git("merge", "feature");
  } catch {
    // 意図的なコンフリクト
  }

  const [state] = await loadGitPathStates(cwd);
  assert.equal(state.conflicted, true);
  assert.ok(state.conflictLineStat);
  assert.ok(state.conflictLineStat.added > 0);
  assert.equal(state.stagedLineStat, undefined);
  assert.equal(state.unstagedLineStat, undefined);
});
