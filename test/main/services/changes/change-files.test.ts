import assert from "node:assert/strict";
import { test } from "vitest";

import { buildChangeFiles } from "../../../../src/main/services/changes/change-files.ts";

test("staged と unstaged を分けて行数を引き継ぎ、ignore されたファイルは並べない", () => {
  const pathStates = [
    {
      path: "src/a.ts",
      indexStatus: "M",
      worktreeStatus: "",
      conflicted: false,
      ignored: false,
      stagedLineStat: { added: 2, deleted: 1 },
    },
    { path: "src/b.ts", indexStatus: "", worktreeStatus: "M", conflicted: false, ignored: false },
    {
      path: "src/c.ts",
      indexStatus: "A",
      worktreeStatus: "M",
      conflicted: false,
      ignored: false,
      stagedLineStat: { added: 10, deleted: 0 },
      unstagedLineStat: { added: 3, deleted: 2 },
    },
    {
      path: "notes/todo.md",
      indexStatus: "",
      worktreeStatus: "??",
      conflicted: false,
      ignored: false,
      unstagedLineStat: { added: 5, deleted: 0 },
    },
    { path: "dist/app.js", indexStatus: "", worktreeStatus: "", conflicted: false, ignored: true },
  ];

  const { changedPaths, stagedFiles, unstagedFiles } = buildChangeFiles(pathStates);
  assert.deepEqual(changedPaths, ["src/a.ts", "src/b.ts", "src/c.ts", "notes/todo.md"]);
  assert.deepEqual(stagedFiles, [
    { path: "src/a.ts", status: "M", lineStat: { added: 2, deleted: 1 } },
    { path: "src/c.ts", status: "A", lineStat: { added: 10, deleted: 0 } },
  ]);

  assert.deepEqual(unstagedFiles, [
    { path: "src/b.ts", status: "M", lineStat: undefined },
    { path: "src/c.ts", status: "M", lineStat: { added: 3, deleted: 2 } },
    { path: "notes/todo.md", status: "??", lineStat: { added: 5, deleted: 0 } },
  ]);
});

test("conflicted な file は staged/unstaged から外れ Conflicted 向けに行数を引き継ぐ", () => {
  const pathStates = [
    {
      path: "src/conflict.ts",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: true,
      ignored: false,
      conflictLineStat: { added: 4, deleted: 0 },
    },
    { path: "src/b.ts", indexStatus: "", worktreeStatus: "M", conflicted: false, ignored: false },
  ];

  assert.deepEqual(buildChangeFiles(pathStates), {
    changedPaths: ["src/conflict.ts", "src/b.ts"],
    conflictedFiles: [{ path: "src/conflict.ts", status: "!", lineStat: { added: 4, deleted: 0 } }],
    stagedFiles: [],
    unstagedFiles: [{ path: "src/b.ts", status: "M", lineStat: undefined }],
  });
});
