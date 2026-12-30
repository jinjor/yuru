#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// main に push する commit の Yuru.app をビルドし、下書きの Release に置く。
// pre-push hook から、hook の標準入力を渡して呼ぶ。公開は push を受けた CI (release.yml) が行う。

const REPO = "jinjor/yuru";
const ASSET_NAME = "Yuru-darwin-arm64.zip";

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

// 各行は `<local ref> SP <local oid> SP <remote ref> SP <remote oid>` (githooks の pre-push)。
// ref の削除では local oid がすべて 0 になる。
function readCommitPushedToMain() {
  const pushes = fs
    .readFileSync(0, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split(" "));
  const main = pushes.find(([, , remoteRef]) => remoteRef === "refs/heads/main");
  return main && !/^0+$/.test(main[1]) ? main[1] : null;
}

function findRelease(tag) {
  const releases = JSON.parse(
    execFileSync(
      "gh",
      ["release", "list", "--repo", REPO, "--limit", "100", "--json", "tagName,isDraft"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
  return releases.find((release) => release.tagName === tag);
}

// 作業中のフォルダの変更や node_modules が混ざらないよう、commit を別の場所に取り出してビルドする。
function buildArchive(commit, workDir) {
  const sourceDir = path.join(workDir, "source");
  const sourceArchive = path.join(workDir, "source.tar");
  const archivePath = path.join(workDir, ASSET_NAME);
  fs.mkdirSync(sourceDir);
  run("git", ["archive", "--output", sourceArchive, commit]);
  run("tar", ["-xf", sourceArchive, "-C", sourceDir]);
  run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: sourceDir });
  run("npm", ["run", "build"], { cwd: sourceDir });
  const packageDir = path.join(workDir, "package");
  run("node", ["scripts/release/package-app.mjs", packageDir], { cwd: sourceDir });
  const appPath = path.join(packageDir, "Yuru-darwin-arm64", "Yuru.app");
  // 手元のファイルに付いた拡張属性 (com.apple.provenance など) は、配布物に入れない。
  run("ditto", ["-c", "-k", "--norsrc", "--noextattr", "--keepParent", appPath, archivePath]);
  return archivePath;
}

const commit = readCommitPushedToMain();
if (commit) {
  const tag = `build-${commit}`;
  const existing = findRelease(tag);
  if (existing && !existing.isDraft) {
    console.log(`${tag} has already been released.`);
  } else {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-release-"));
    try {
      const archivePath = buildArchive(commit, workDir);
      if (existing) {
        // 前の push が途中で失敗したときの下書き。
        run("gh", ["release", "delete", tag, "--repo", REPO, "--yes"]);
      }
      run("gh", [
        "release",
        "create",
        tag,
        archivePath,
        "--repo",
        REPO,
        "--draft",
        "--title",
        tag,
        "--notes",
        "",
      ]);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
}
