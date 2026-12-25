import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test, vi } from "vitest";
import {
  resolvePathLinkAcrossWorktrees,
  type WorktreeRoot,
} from "../../../../src/main/services/worktree-files/file-io.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-resolve-path-link-")));
const repoPath = path.join(root, "repo");
const fixPath = path.join(repoPath, ".yuru", "worktrees", "fix");
const otherPath = path.join(root, "other");

function write(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "");
}

write(path.join(repoPath, "src", "shared.ts"));
write(path.join(repoPath, "src", "main-only.ts"));
write(path.join(repoPath, "..notes.txt"));
write(path.join(fixPath, "src", "shared.ts"));
write(path.join(fixPath, "src", "fix-only.ts"));
write(path.join(root, "notes.md"));
fs.mkdirSync(otherPath);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const worktrees: WorktreeRoot[] = [
  { worktreeId: "main", worktreePath: repoPath },
  { worktreeId: "fix", worktreePath: fixPath },
];

test("相対パスは、それを持つ worktree が 1 つなら 1 件返す", async () => {
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "src/main-only.ts"), [
    {
      kind: "file",
      worktreeId: "main",
      path: "src/main-only.ts",
    },
  ]);
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "src/fix-only.ts"), [
    {
      kind: "file",
      worktreeId: "fix",
      path: "src/fix-only.ts",
    },
  ]);
});

test("相対パスを複数の worktree が持てば、すべての候補を返す", async () => {
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "src/shared.ts"), [
    {
      kind: "file",
      worktreeId: "main",
      path: "src/shared.ts",
    },
    {
      kind: "file",
      worktreeId: "fix",
      path: "src/shared.ts",
    },
  ]);
});

test("基準のルートから別の worktree の中に入る相対パスは、その worktree 1 件を返す", async () => {
  assert.deepEqual(
    await resolvePathLinkAcrossWorktrees(worktrees, ".yuru/worktrees/fix/src/shared.ts"),
    [
      {
        kind: "file",
        worktreeId: "fix",
        path: "src/shared.ts",
      },
    ],
  );
});

test("絶対パスは含む worktree で開き、外なら先頭の worktree で外のファイルとして返す", async () => {
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, path.join(fixPath, "src")), [
    {
      kind: "directory",
      worktreeId: "fix",
      path: "src",
    },
  ]);
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, path.join(root, "notes.md")), [
    {
      kind: "file",
      worktreeId: "main",
      path: path.join(root, "notes.md"),
    },
  ]);
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "../notes.md"), [
    {
      kind: "file",
      worktreeId: "main",
      path: path.join(root, "notes.md"),
    },
  ]);
});

test("どこにも無いパスは空配列", async () => {
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "src/missing.ts"), []);
  assert.deepEqual(
    await resolvePathLinkAcrossWorktrees(worktrees, path.join(root, "missing.md")),
    [],
  );
  assert.deepEqual(await resolvePathLinkAcrossWorktrees([], "src/shared.ts"), []);
});

test("~/ で始まるパスはホーム基準の絶対パスとして解決する", async (t) => {
  const claudeFile = path.join(root, ".claude", "plans", "note.md");
  write(claudeFile);
  // worktree 内に同名の ~ ディレクトリがあっても、文字列ルールとしてホームへ展開する。
  write(path.join(repoPath, "~", ".claude", "plans", "note.md"));
  const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(root);
  t.onTestFinished(() => homedirSpy.mockRestore());

  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "~/.claude/plans/note.md"), [
    {
      kind: "file",
      worktreeId: "main",
      path: claudeFile,
    },
  ]);
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "~/.claude/"), [
    {
      kind: "directory",
      worktreeId: "main",
      path: path.join(root, ".claude"),
    },
  ]);
  // ホーム展開の結果が worktree の中を指していれば、その worktree の相対パスにする。
  assert.deepEqual(
    await resolvePathLinkAcrossWorktrees(worktrees, "~/repo/.yuru/worktrees/fix/src/shared.ts"),
    [
      {
        kind: "file",
        worktreeId: "fix",
        path: "src/shared.ts",
      },
    ],
  );
});

test(".. で始まる名前のファイルは worktree 内として解決し、ルート自身は空文字を返す", async () => {
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, "..notes.txt"), [
    {
      kind: "file",
      worktreeId: "main",
      path: "..notes.txt",
    },
  ]);
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(worktrees, fixPath), [
    {
      kind: "directory",
      worktreeId: "fix",
      path: "",
    },
  ]);
});

test("単一 worktree のときは相対パス・絶対パス・外のパスをその worktree 基準で解決する", async () => {
  const single: WorktreeRoot[] = [{ worktreeId: "fix", worktreePath: fixPath }];

  assert.deepEqual(await resolvePathLinkAcrossWorktrees(single, "./src/shared.ts"), [
    { kind: "file", worktreeId: "fix", path: "src/shared.ts" },
  ]);
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(single, "src/"), [
    { kind: "directory", worktreeId: "fix", path: "src" },
  ]);
  assert.deepEqual(
    await resolvePathLinkAcrossWorktrees(single, path.join(fixPath, "src/shared.ts")),
    [{ kind: "file", worktreeId: "fix", path: "src/shared.ts" }],
  );
  // repo root 基準の相対パスは解決しない
  assert.deepEqual(
    await resolvePathLinkAcrossWorktrees(single, ".yuru/worktrees/fix/src/shared.ts"),
    [],
  );
  // 存在しないパス・ファイル配下
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(single, "src/shared.ts/inner"), []);
  // 外のディレクトリと末尾スラッシュ
  assert.deepEqual(await resolvePathLinkAcrossWorktrees(single, `${otherPath}/`), [
    { kind: "directory", worktreeId: "fix", path: otherPath },
  ]);
  // .. で外に出る相対パス
  assert.deepEqual(
    await resolvePathLinkAcrossWorktrees(
      single,
      path.relative(fixPath, path.join(root, "notes.md")),
    ),
    [{ kind: "file", worktreeId: "fix", path: path.join(root, "notes.md") }],
  );
});
