import assert from "node:assert/strict";
import { test } from "vitest";

import {
  ROOT_DIRECTORY_PATH,
  applyDirectoryListing,
  buildVisibleTreeRows,
  buildWatchTargets,
  normalizeExpandedDirectories,
  removeDirectorySubtrees,
} from "../../../src/renderer/files/fileTree.ts";
import type { FileTreeNode } from "../../../src/shared/worktree-files.ts";

// 取得済みの子。まだ取っていない (null) なら、テストを落とす。
function childrenOf(node: FileTreeNode | undefined): FileTreeNode[] {
  assert.ok(node?.children);
  return node.children;
}

function file(path: string): FileTreeNode {
  return {
    id: path,
    path,
    name: path.split("/").pop() ?? path,
    kind: "file",
    children: null,
  };
}

function directory(path: string, children: FileTreeNode[] = []): FileTreeNode {
  return {
    id: path,
    path,
    name: path.split("/").pop() ?? path,
    kind: "directory",
    children,
  };
}

const tree = [
  directory("docs", [file("docs/readme.md")]),
  directory("src", [
    directory("src/components", [
      file("src/components/Button.tsx"),
      file("src/components/Input.tsx"),
    ]),
    file("src/index.ts"),
  ]),
  file("package.json"),
];

test("normalizeExpandedDirectories は存在する path かつ祖先が開いているものだけ残す", () => {
  const expanded = normalizeExpandedDirectories(["src/components", "docs", "missing", "src"], tree);

  assert.deepEqual(Array.from(expanded), ["docs", "src", "src/components"]);
});

test("normalizeExpandedDirectories は親が開いていない子孫 path を落とす", () => {
  const expanded = normalizeExpandedDirectories(["src/components"], tree);

  assert.deepEqual(Array.from(expanded), []);
});

test("applyDirectoryListing は残っている directory の取得済み子孫を維持する", () => {
  const update = applyDirectoryListing(tree, ROOT_DIRECTORY_PATH, [
    directory("src"),
    directory("vendor"),
    file("package.json"),
  ]);
  assert.ok(update);

  assert.deepEqual(update.removedDirectoryPaths, ["docs"]);
  assert.deepEqual(
    update.treeData.map((node) => node.path),
    ["src", "vendor", "package.json"],
  );
  assert.deepEqual(
    childrenOf(update.treeData[0]).map((node) => node.path),
    ["src/components", "src/index.ts"],
  );
  assert.deepEqual(
    childrenOf(childrenOf(update.treeData[0])[0]).map((node) => node.path),
    ["src/components/Button.tsx", "src/components/Input.tsx"],
  );
});

test("applyDirectoryListing は更新対象の直下から消えた directory を返す", () => {
  const update = applyDirectoryListing(tree, "src", [file("src/index.ts")]);
  assert.ok(update);

  assert.deepEqual(update.removedDirectoryPaths, ["src/components"]);
  assert.deepEqual(
    childrenOf(update.treeData[1]).map((node) => node.path),
    ["src/index.ts"],
  );
});

test("applyDirectoryListing は更新対象が既に消えていれば更新しない", () => {
  assert.equal(applyDirectoryListing(tree, "missing", [file("missing/index.ts")]), null);
});

test("removeDirectorySubtrees は削除が確定した directory 配下だけを除去する", () => {
  const remaining = removeDirectorySubtrees(
    ["docs", "src", "src/components", "src/components/forms", "not-yet-loaded"],
    ["src/components"],
  );

  assert.deepEqual(Array.from(remaining), ["docs", "src", "not-yet-loaded"]);
});

test("buildVisibleTreeRows は展開中の directory だけを辿る", () => {
  const rows = buildVisibleTreeRows(tree, new Set(["src"]));

  assert.deepEqual(
    rows.map((row) => ({
      depth: row.depth,
      isOpen: row.isOpen,
      path: row.node.path,
    })),
    [
      { depth: 0, isOpen: false, path: "docs" },
      { depth: 0, isOpen: true, path: "src" },
      { depth: 1, isOpen: false, path: "src/components" },
      { depth: 1, isOpen: false, path: "src/index.ts" },
      { depth: 0, isOpen: false, path: "package.json" },
    ],
  );
});

test("buildVisibleTreeRows は展開済みの子孫 directory の中身も含める", () => {
  const rows = buildVisibleTreeRows(tree, new Set(["src", "src/components"]));

  assert.deepEqual(
    rows.map((row) => row.node.path),
    [
      "docs",
      "src",
      "src/components",
      "src/components/Button.tsx",
      "src/components/Input.tsx",
      "src/index.ts",
      "package.json",
    ],
  );
});

test("buildWatchTargets は root を常に含めて path をソートする", () => {
  const targets = buildWatchTargets(new Set(["src/components", "docs", "src"]));

  assert.deepEqual(targets, [ROOT_DIRECTORY_PATH, "docs", "src", "src/components"]);
});
