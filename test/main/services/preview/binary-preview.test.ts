import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

import type { GitDiffScope } from "../../../../src/shared/changes.ts";
import { resolveDiffSources } from "../../../../src/main/services/changes/diff-source.ts";
import {
  getPreviewDiffDocument,
  getPreviewFileDocument,
} from "../../../../src/main/services/preview/binary-preview.ts";

async function loadPreviewDiffDocument(dir: string, filePath: string, scope?: GitDiffScope) {
  const sources = await resolveDiffSources(dir, filePath, scope ?? null);
  return getPreviewDiffDocument(dir, filePath, sources);
}

type Side = NonNullable<Awaited<ReturnType<typeof getPreviewDiffDocument>>["current"]>;

// 中身のある側。無い (null) なら、テストを落とす。
function present(side: Side | null): Side {
  assert.ok(side);
  return side;
}

// 16bit PCM モノラルの WAV (RIFF/WAVE の仕様どおりのヘッダ + サンプル)
function makeWav(sampleCount: number, value: number): Buffer {
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // fmt チャンクの長さ
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // モノラル
  buffer.writeUInt32LE(8000, 24); // サンプリングレート
  buffer.writeUInt32LE(8000 * 2, 28); // バイト毎秒
  buffer.writeUInt16LE(2, 32); // ブロックサイズ
  buffer.writeUInt16LE(16, 34); // ビット深度
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < sampleCount; i++) {
    buffer.writeInt16LE(value, 44 + i * 2);
  }
  return buffer;
}

const quietWav = makeWav(64, 1000);
const loudWav = makeWav(96, 12000);

function sourcePath(side: Side | null): string {
  return present(side).absolutePath;
}

function readSide(side: Side | null): Buffer {
  return fs.readFileSync(sourcePath(side));
}

function cleanGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.GIT_DIR;
  delete next.GIT_WORK_TREE;
  return next;
}

function git(args: string[], cwd: string) {
  execFileSync("git", args, { cwd, env: cleanGitEnv(process.env), stdio: "ignore" });
}

function makeRepo(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-preview-"));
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

test("作業ツリーのファイルはコピーせず、そのまま指す", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "theme.wav"), quietWav);
  commitAll(dir, "init");
  fs.writeFileSync(path.join(dir, "theme.wav"), loudWav);

  const document = await loadPreviewDiffDocument(dir, "theme.wav", "unstaged");
  assert.equal(document.path, "theme.wav");
  assert.equal(sourcePath(document.current), path.join(dir, "theme.wav"));
  assert.equal(present(document.current).byteLength, loudWav.byteLength);
  assert.equal(present(document.original).byteLength, quietWav.byteLength);
});

test("git の中にしかない側は取り出してから指す", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "theme.wav"), quietWav);
  commitAll(dir, "init");
  fs.writeFileSync(path.join(dir, "theme.wav"), loudWav);

  const document = await loadPreviewDiffDocument(dir, "theme.wav", "unstaged");
  assert.notEqual(sourcePath(document.original), path.join(dir, "theme.wav"));
  assert.deepEqual(readSide(document.original), quietWav);
  // 拡張子は残す (Chromium が形式を判断する手がかり)
  assert.equal(path.extname(sourcePath(document.original)), ".wav");
  // blob OID は不変なので、2 回目も同じ場所・同じ識別子になる
  const again = await loadPreviewDiffDocument(dir, "theme.wav", "unstaged");
  assert.equal(present(again.original).contentId, present(document.original).contentId);
});

test("中身が変わると版の識別子も変わる", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "theme.wav"), quietWav);
  commitAll(dir, "init");

  const before = await loadPreviewDiffDocument(dir, "theme.wav");
  assert.equal(present(before.original).contentId, present(before.current).contentId);

  fs.writeFileSync(path.join(dir, "theme.wav"), loudWav);
  const after = await loadPreviewDiffDocument(dir, "theme.wav", "unstaged");
  assert.equal(sourcePath(after.current), sourcePath(before.current));
  assert.notEqual(present(after.current).contentId, present(before.current).contentId);
});

test("追加は original なし、削除は current なしで表す", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "kept.wav"), quietWav);
  fs.writeFileSync(path.join(dir, "removed.wav"), quietWav);
  commitAll(dir, "init");
  fs.writeFileSync(path.join(dir, "added.wav"), loudWav);
  fs.rmSync(path.join(dir, "removed.wav"));

  const added = await loadPreviewDiffDocument(dir, "added.wav", "unstaged");
  assert.equal(added.original, null);
  assert.equal(present(added.current).byteLength, loudWav.byteLength);

  const removed = await loadPreviewDiffDocument(dir, "removed.wav", "unstaged");
  assert.deepEqual(readSide(removed.original), quietWav);
  assert.equal(removed.current, null);
});

test("staged は index の内容、unstaged は作業ツリーの内容を現在側にする", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "theme.wav"), quietWav);
  commitAll(dir, "init");
  // index に loud を stage し、その後 worktree を quiet に戻す (index と worktree がずれた状態)
  fs.writeFileSync(path.join(dir, "theme.wav"), loudWav);
  git(["add", "theme.wav"], dir);
  fs.writeFileSync(path.join(dir, "theme.wav"), quietWav);

  const staged = await loadPreviewDiffDocument(dir, "theme.wav", "staged");
  assert.deepEqual(readSide(staged.original), quietWav);
  assert.deepEqual(readSide(staged.current), loudWav);

  const unstaged = await loadPreviewDiffDocument(dir, "theme.wav", "unstaged");
  assert.deepEqual(readSide(unstaged.original), loudWav);
  assert.deepEqual(readSide(unstaged.current), quietWav);
});

test("worktree 外のファイルは差分なしで返す", async (t) => {
  const dir = makeRepo(t);
  const outside = path.join(dir, "outside.wav");
  fs.writeFileSync(outside, quietWav);

  const document = await getPreviewFileDocument(outside);
  assert.ok(document);
  assert.equal(document.path, outside);
  assert.equal(present(document.original).contentId, present(document.current).contentId);
  assert.equal(sourcePath(document.current), outside);
  assert.equal(present(document.current).byteLength, quietWav.byteLength);

  assert.equal(await getPreviewFileDocument(path.join(dir, "missing.wav")), null);
  assert.equal(await getPreviewFileDocument(dir), null);
});
