import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { findAppDifferences } from "../../scripts/release/verify-release.mjs";
import { createApp, signApp } from "./yuru-app-fixture.js";

let tempDir: string;
let expectedApp: string;
let actualApp: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-verify-release-"));
  expectedApp = path.join(tempDir, "expected", "Yuru.app");
  actualApp = path.join(tempDir, "actual", "Yuru.app");
  for (const app of [expectedApp, actualApp]) {
    createApp(app, "v1");
    fs.copyFileSync("/usr/bin/true", path.join(app, "Contents/Resources/app/tool"));
    fs.symlinkSync("version", path.join(app, "Contents/Resources/app/link"));
  }
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("署名によるものしか違わなければ、違いはない", () => {
  signApp(actualApp);
  const executable = "Contents/MacOS/Yuru";
  expect(fs.readFileSync(path.join(actualApp, executable))).not.toEqual(
    fs.readFileSync(path.join(expectedApp, executable)),
  );
  expect(findAppDifferences(expectedApp, actualApp)).toEqual([]);
});

test("アプリのコード、足りないファイル、余分なファイル、symlink の違いを見つける", () => {
  const appDir = path.join(actualApp, "Contents/Resources/app");
  fs.writeFileSync(path.join(appDir, "version"), "v2");
  fs.rmSync(path.join(appDir, "bin/yuru"));
  fs.writeFileSync(path.join(appDir, "extra"), "");
  fs.rmSync(path.join(appDir, "link"));
  fs.symlinkSync("extra", path.join(appDir, "link"));
  expect(findAppDifferences(expectedApp, actualApp)).toEqual([
    "changed: Contents/Resources/app/link",
    "changed: Contents/Resources/app/version",
    "missing: Contents/Resources/app/bin/yuru",
    "unexpected: Contents/Resources/app/extra",
  ]);
});

test("同梱した実行ファイルは、Mach-O でも中身を比べる", () => {
  fs.appendFileSync(path.join(actualApp, "Contents/Resources/app/tool"), "changed");
  expect(findAppDifferences(expectedApp, actualApp)).toEqual([
    "changed: Contents/Resources/app/tool",
  ]);
});

test("実行権限と、Electron のバージョンを書いた Info.plist の違いを見つける", () => {
  fs.chmodSync(path.join(actualApp, "Contents/Resources/app/tool"), 0o644);
  fs.appendFileSync(path.join(actualApp, "Contents/Info.plist"), "<!-- changed -->");
  expect(findAppDifferences(expectedApp, actualApp)).toEqual([
    "changed: Contents/Info.plist",
    "changed: Contents/Resources/app/tool",
  ]);
});
