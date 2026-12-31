import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildIgnoredPathSet,
  buildTreeStatusMap,
  isIgnoredPath,
} from "../../../../../src/renderer/components/ExplorerPanel/WorktreeFileTree/gitStatus.ts";

test("buildTreeStatusMap は path ごとに優先度の高い変更状態を使う", () => {
  const statuses = buildTreeStatusMap([
    { path: "src/a.ts", indexStatus: "M", worktreeStatus: "", conflicted: false, ignored: false },
    {
      path: "src/nested/b.ts",
      indexStatus: "A",
      worktreeStatus: "M",
      conflicted: false,
      ignored: false,
    },
    {
      path: "ignored/file.ts",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: false,
      ignored: true,
    },
  ]);

  assert.equal(statuses.get("src"), "A");
  assert.equal(statuses.get("src/nested"), "A");
  assert.equal(statuses.get("src/nested/b.ts"), "A");
  assert.equal(statuses.has("ignored"), false);
});

test("buildTreeStatusMap は worktree 側で削除された file を D として扱う", () => {
  const statuses = buildTreeStatusMap([
    {
      path: "src/deleted.ts",
      indexStatus: "M",
      worktreeStatus: "D",
      conflicted: false,
      ignored: false,
    },
  ]);

  assert.equal(statuses.get("src"), "D");
  assert.equal(statuses.get("src/deleted.ts"), "D");
});

test("buildTreeStatusMap は conflicted を最優先で directory に伝播する", () => {
  const statuses = buildTreeStatusMap([
    { path: "src/a.ts", indexStatus: "A", worktreeStatus: "", conflicted: false, ignored: false },
    {
      path: "src/conflict.ts",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: true,
      ignored: false,
    },
  ]);

  assert.equal(statuses.get("src"), "!");
  assert.equal(statuses.get("src/conflict.ts"), "!");
  assert.equal(statuses.get("src/a.ts"), "A");
});

test("ignore された directory の配下だけを薄く表示する", () => {
  const ignoredPaths = buildIgnoredPathSet([
    {
      path: "node_modules",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: false,
      ignored: true,
    },
    {
      path: "src/generated.log",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: false,
      ignored: true,
    },
  ]);

  assert.equal(isIgnoredPath("node_modules", ignoredPaths), true);
  assert.equal(isIgnoredPath("node_modules/react/index.js", ignoredPaths), true);
  assert.equal(isIgnoredPath("src/generated.log", ignoredPaths), true);
  assert.equal(isIgnoredPath("src", ignoredPaths), false);
  assert.equal(isIgnoredPath("src/other.ts", ignoredPaths), false);
});
