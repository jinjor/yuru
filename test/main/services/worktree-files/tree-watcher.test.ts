import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

import { FileTreeWatcher } from "../../../../src/main/services/worktree-files/tree-watcher.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yuru-tree-watcher-"));
}

interface Change {
  rootPath: string;
  relativePath: string;
}

function createRecordingWatcher(t: TestContext) {
  const changes: Change[] = [];
  const fileTreeWatcher = new FileTreeWatcher();
  t.onTestFinished(() => fileTreeWatcher.stop());
  // 変更を、ルートとそこからの相対パスで記録する監視を始める。返す関数でやめる。
  const watch = (rootPath: string, relativePath: string) =>
    fileTreeWatcher.watch(rootPath, relativePath, () => {
      changes.push({ rootPath, relativePath });
    });
  return { changes, fileTreeWatcher, watch };
}

function hasChange(changes: Change[], rootPath: string, relativePath: string): boolean {
  return changes.some(
    (change) => change.rootPath === rootPath && change.relativePath === relativePath,
  );
}

// 監視を始めた直後の変更は OS が取りこぼすことがあるので、通知が来るまで directory に
// ファイルを書き足し続ける。
async function writeUntilNotified(
  changes: Change[],
  rootPath: string,
  relativePath: string,
  directory: string,
): Promise<void> {
  const deadline = Date.now() + 5000;
  let count = 0;
  while (!hasChange(changes, rootPath, relativePath)) {
    if (Date.now() > deadline) {
      assert.fail(`${rootPath}:${relativePath} was not notified: ${JSON.stringify(changes)}`);
    }
    fs.writeFileSync(path.join(directory, `change-${count}.txt`), "x");
    count += 1;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

// 通知の間引き (120ms) より十分に長く待って、来ないことを確かめる。
function waitPastDebounce() {
  return new Promise((resolve) => setTimeout(resolve, 500));
}

test("FileTreeWatcher は監視しているディレクトリの変更を、そのディレクトリに知らせる", async (t) => {
  const root = makeTempDir();
  fs.mkdirSync(path.join(root, "sub"));
  const { changes, watch } = createRecordingWatcher(t);

  watch(root, "");
  watch(root, "sub");

  await writeUntilNotified(changes, root, "sub", path.join(root, "sub"));
  await writeUntilNotified(changes, root, "", root);
});

test("FileTreeWatcher はやめた監視の変更を知らせない", async (t) => {
  const root = makeTempDir();
  fs.mkdirSync(path.join(root, "sub"));
  const { changes, watch } = createRecordingWatcher(t);

  watch(root, "");
  const stop = watch(root, "sub");
  stop();
  fs.writeFileSync(path.join(root, "sub", "x.txt"), "x");

  await waitPastDebounce();
  assert.ok(!hasChange(changes, root, "sub"), JSON.stringify(changes));
});

test("FileTreeWatcher はルートを消すとき、そのルートを監視していれば止める", async (t) => {
  const root = makeTempDir();
  const otherRoot = makeTempDir();
  const { changes, fileTreeWatcher, watch } = createRecordingWatcher(t);

  watch(root, "");
  watch(otherRoot, "");
  fileTreeWatcher.stopRoot(makeTempDir());
  await writeUntilNotified(changes, root, "", root);

  fileTreeWatcher.stopRoot(root);
  await waitPastDebounce();
  changes.length = 0;
  fs.writeFileSync(path.join(root, "after-stop.txt"), "x");
  await writeUntilNotified(changes, otherRoot, "", otherRoot);
  await waitPastDebounce();
  assert.ok(!changes.some((change) => change.rootPath === root), JSON.stringify(changes));
});

test("FileTreeWatcher は無いディレクトリを監視しない", (t) => {
  const root = makeTempDir();
  const { watch } = createRecordingWatcher(t);

  assert.doesNotThrow(() => watch(root, "missing")());
});
