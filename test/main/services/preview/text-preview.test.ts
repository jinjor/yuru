import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import type { GitDiffScope } from "../../../../src/shared/changes.ts";

import {
  readDiffBuffers,
  resolveDiffSources,
} from "../../../../src/main/services/changes/diff-source.ts";
import {
  getFileDocument,
  toGitDiffDocument,
} from "../../../../src/main/services/preview/text-preview.ts";
import { readWorktreeFile } from "../../../../src/main/services/worktree-files/file-io.ts";

async function loadGitDiffDocument(cwd: string, filePath: string, scope?: GitDiffScope) {
  const sources = await resolveDiffSources(cwd, filePath, scope);
  const buffers = await readDiffBuffers(cwd, sources);
  return toGitDiffDocument(filePath, buffers);
}

function cleanGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.GIT_DIR;
  delete next.GIT_WORK_TREE;
  return next;
}

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, env: cleanGitEnv(process.env), stdio: "ignore" });
}

function makeRepo(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-diff-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  git(["init"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
  return dir;
}

function commitAll(dir: string, message: string): void {
  git(["add", "."], dir);
  git(["-c", "commit.gpgsign=false", "commit", "-m", message], dir);
}

function setDefaultBranch(dir: string, branch: string): void {
  git(["update-ref", `refs/remotes/origin/${branch}`, `refs/heads/${branch}`], dir);
  git(["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${branch}`], dir);
}

test("toGitDiffDocument は空ファイル ('') と削除ファイル (null) を区別する", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "empty.txt"), "");
  fs.writeFileSync(path.join(dir, "deleted.txt"), "line1\nline2\n");
  commitAll(dir, "init");

  // 空ファイルは変更なし: current は "" (存在する)、original も ""
  const emptyDoc = await loadGitDiffDocument(dir, "empty.txt");
  assert.equal(emptyDoc.currentContent, "");
  assert.equal(emptyDoc.originalContent, "");

  // 作業ツリーから削除: current は null、original は HEAD の内容
  fs.rmSync(path.join(dir, "deleted.txt"));
  const deletedDoc = await loadGitDiffDocument(dir, "deleted.txt");
  assert.equal(deletedDoc.currentContent, null);
  assert.equal(deletedDoc.originalContent, "line1\nline2\n");
});

test("staged 表示の current は index 内容、編集 seed は作業ツリー内容で、ガター base は index", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "v1\n");
  commitAll(dir, "init");
  // index に v2 を stage し、その後 worktree を v3 にする (index と worktree がずれた状態)
  fs.writeFileSync(path.join(dir, "a.txt"), "v2\n");
  git(["add", "a.txt"], dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "v3\n");

  // 閲覧の staged 差分の current 側は index の内容
  const stagedDoc = await loadGitDiffDocument(dir, "a.txt", "staged");
  assert.equal(stagedDoc.currentContent, "v2\n");

  // 編集モードの seed は作業ツリーの実ファイル (index ではない)
  assert.equal(await readWorktreeFile(dir, "a.txt"), "v3\n");

  // 編集中のガター base は unstaged の元 = index の内容
  const unstagedDoc = await loadGitDiffDocument(dir, "a.txt", "unstaged");
  assert.equal(unstagedDoc.originalContent, "v2\n");
  assert.equal(unstagedDoc.currentContent, "v3\n");
});

test("toGitDiffDocument は新規追加ファイルの original を null にする", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
  commitAll(dir, "init");

  fs.writeFileSync(path.join(dir, "added.txt"), "new content\n");
  const doc = await loadGitDiffDocument(dir, "added.txt");
  assert.equal(doc.originalContent, null);
  assert.equal(doc.currentContent, "new content\n");
});

test("base 表示は fork 元の内容と HEAD の内容を返し rename 元も解決する", async (t) => {
  const dir = makeRepo(t);
  git(["symbolic-ref", "HEAD", "refs/heads/main"], dir);
  fs.writeFileSync(path.join(dir, "before.txt"), "line 1\nline 2\nline 3\n");
  commitAll(dir, "base");
  setDefaultBranch(dir, "main");
  git(["switch", "-c", "feature"], dir);
  git(["mv", "before.txt", "after.txt"], dir);
  fs.writeFileSync(path.join(dir, "after.txt"), "line 1\nfeature\nline 3\n");
  commitAll(dir, "feature");

  const doc = await loadGitDiffDocument(dir, "after.txt", "base");
  assert.equal(doc.originalContent, "line 1\nline 2\nline 3\n");
  assert.equal(doc.currentContent, "line 1\nfeature\nline 3\n");
});

test("getFileDocument は worktree 外のファイルを差分なし (original = current) で返す", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-external-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "memo.md");
  fs.writeFileSync(file, "hello\n");

  const doc = await getFileDocument(file);
  assert.ok(doc);
  assert.equal(doc.path, file);
  assert.equal(doc.originalContent, "hello\n");
  assert.equal(doc.currentContent, "hello\n");
  assert.equal(doc.isBinary, false);
  assert.equal(doc.size, 6);
});

test("getFileDocument は空ファイルを '' で返し、binary は内容を送らない", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-external-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const emptyFile = path.join(dir, "empty.txt");
  fs.writeFileSync(emptyFile, "");
  const binaryFile = path.join(dir, "image.bin");
  fs.writeFileSync(binaryFile, Buffer.from([0x89, 0x50, 0x00, 0x47]));

  const emptyDoc = await getFileDocument(emptyFile);
  assert.ok(emptyDoc);
  assert.equal(emptyDoc.originalContent, "");
  assert.equal(emptyDoc.currentContent, "");
  assert.equal(emptyDoc.isBinary, false);

  const binaryDoc = await getFileDocument(binaryFile);
  assert.ok(binaryDoc);
  assert.equal(binaryDoc.isBinary, true);
  assert.equal(binaryDoc.originalContent, "");
  assert.equal(binaryDoc.currentContent, "");
  assert.equal(binaryDoc.size, 4);
});

test("getFileDocument は不在ファイルとディレクトリを null で返す", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-external-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(await getFileDocument(path.join(dir, "missing.txt")), null);
  assert.equal(await getFileDocument(dir), null);
});
