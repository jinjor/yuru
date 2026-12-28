import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vitest";

import { FileChangeLog } from "../../../../src/main/infra/language-server/file-change-log.ts";

let rootPath: string;
let fileChangeLog: FileChangeLog;

beforeEach(() => {
  rootPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-file-change-log-")));
  fs.mkdirSync(path.join(rootPath, "src"));
  fs.mkdirSync(path.join(rootPath, ".hidden"));
  fs.writeFileSync(path.join(rootPath, "src/old.ts"), "");
});

afterEach(() => {
  fileChangeLog.close();
  fs.rmSync(rootPath, { recursive: true, force: true });
});

// OS の監視は、始める前の変更が遅れて届いたり、始めた直後の変更が届かなかったりするので、
// 前後で少し待つ。
async function startLog(): Promise<void> {
  await sleep(200);
  fileChangeLog = new FileChangeLog(rootPath);
  await sleep(200);
}

test("変わったファイルと消えたファイルを、直下の隠しディレクトリを除いて 1 度だけ返す", async () => {
  await startLog();
  fs.writeFileSync(path.join(rootPath, ".hidden/ignored.ts"), "1");
  fs.writeFileSync(path.join(rootPath, "src/new.ts"), "1");
  fs.rmSync(path.join(rootPath, "src/old.ts"));

  const changes = new Map<string, string>();
  await expect
    .poll(() => {
      for (const change of fileChangeLog.takeChanges()) {
        changes.set(path.relative(rootPath, change.path), change.kind);
      }
      return Object.fromEntries(changes);
    })
    .toEqual({ "src/new.ts": "changed", "src/old.ts": "deleted" });
  assert.equal(fileChangeLog.hasMissedChanges(), false);
  assert.deepEqual(fileChangeLog.takeChanges(), []);
});

test("ディレクトリが現れたら、変更を挙げきれないものとして扱う", async () => {
  await startLog();
  fs.mkdirSync(path.join(rootPath, "src/added"));

  await expect.poll(() => fileChangeLog.hasMissedChanges()).toBe(true);
});
