import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";
import type { TopicWorktree } from "../../../../src/shared/workspace.ts";
import { resolveTopicPathTarget } from "../../../../src/main/services/workspace/path-target.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-path-target-")));
const repoPath = path.join(root, "repo");
const fixPath = path.join(repoPath, ".yuru", "worktrees", "fix");
const otherPath = path.join(root, "other");

function write(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "");
}

write(path.join(repoPath, "src", "shared.ts"));
write(path.join(repoPath, "src", "main-only.ts"));
write(path.join(fixPath, "src", "shared.ts"));
write(path.join(fixPath, "src", "fix-only.ts"));
write(path.join(root, "notes.md"));
fs.mkdirSync(otherPath);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function worktree(worktreeId: string, worktreePath: string, isMain: boolean): TopicWorktree {
  return {
    worktreeId,
    worktreePath,
    repoId: "repo",
    name: worktreeId,
    otherRepoName: null,
    label: worktreeId,
    branch: null,
    headSha: null,
    isMain,
    createdByTopic: !isMain,
  };
}

const worktrees = [worktree("main", repoPath, true), worktree("fix", fixPath, false)];

test("相対パスは、それを持つ worktree が 1 つならそこで開く", async () => {
  assert.deepEqual(await resolveTopicPathTarget(worktrees, "src/main-only.ts"), {
    kind: "file",
    worktreeId: "main",
    path: "src/main-only.ts",
  });
  assert.deepEqual(await resolveTopicPathTarget(worktrees, "src/fix-only.ts"), {
    kind: "file",
    worktreeId: "fix",
    path: "src/fix-only.ts",
  });
});

test("相対パスを複数の worktree が持てば、どれで開くかを選ばせる", async () => {
  assert.deepEqual(await resolveTopicPathTarget(worktrees, "src/shared.ts"), {
    kind: "choose",
    path: "src/shared.ts",
    worktreeIds: ["main", "fix"],
  });
});

test("repo のルートから別の worktree の中に入る相対パスは、その worktree で開く", async () => {
  assert.deepEqual(await resolveTopicPathTarget(worktrees, ".yuru/worktrees/fix/src/shared.ts"), {
    kind: "file",
    worktreeId: "fix",
    path: "src/shared.ts",
  });
});

test("絶対パスは含む worktree で開き、外なら main で外のファイルとして開く", async () => {
  assert.deepEqual(await resolveTopicPathTarget(worktrees, path.join(fixPath, "src")), {
    kind: "directory",
    worktreeId: "fix",
    path: "src",
  });
  assert.deepEqual(await resolveTopicPathTarget(worktrees, path.join(root, "notes.md")), {
    kind: "file",
    worktreeId: "main",
    path: path.join(root, "notes.md"),
  });
  assert.deepEqual(await resolveTopicPathTarget(worktrees, "../notes.md"), {
    kind: "file",
    worktreeId: "main",
    path: path.join(root, "notes.md"),
  });
});

test("どこにも無いパスは null", async () => {
  assert.equal(await resolveTopicPathTarget(worktrees, "src/missing.ts"), null);
  assert.equal(await resolveTopicPathTarget(worktrees, path.join(root, "missing.md")), null);
  assert.equal(await resolveTopicPathTarget([], "src/shared.ts"), null);
});
