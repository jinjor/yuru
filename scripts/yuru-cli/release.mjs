#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { appsDir } from "./app-install.mjs";
import { fail, withoutGitDir } from "./utils.mjs";

const REPO_URL = "https://github.com/jinjor/yuru";
// .github/workflows/release.yml が付ける tag と asset の名前。
const releaseTag = (commit) => `build-${commit}`;
const ASSET_NAME = "Yuru-darwin-arm64.zip";

// ダウンロードした app を、差し替えるまで置いておく場所。rename で差し替えられるよう、
// Yuru.app と同じディレクトリに置く。
const stagingDir = path.join(appsDir, ".yuru-update");
const stagedAppPath = path.join(stagingDir, "Yuru.app");

// main の最新の commit からビルドされた app をダウンロードし、差し替えられる状態にする。
// 起動中の Yuru.app には触らない。
export function downloadLatestApp() {
  if (process.arch !== "arm64") {
    fail(`Yuru is built for Apple silicon only. This Node.js runs on ${process.arch}.`);
  }

  const commit = readLatestCommit();
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const archivePath = path.join(stagingDir, ASSET_NAME);
    console.log(`Downloading Yuru ${commit.slice(0, 8)}`);
    downloadAsset(commit, archivePath);
    execFileSync("ditto", ["-x", "-k", archivePath, stagingDir], { stdio: "inherit" });
    fs.rmSync(archivePath);
    execFileSync("codesign", ["--verify", "--deep", "--strict", stagedAppPath], {
      stdio: "inherit",
    });
  } catch (error) {
    discardDownloadedApp();
    throw error;
  }
}

export function downloadedAppPath() {
  if (!fs.existsSync(stagedAppPath)) {
    throw new Error("The new Yuru.app has not been downloaded.");
  }
  return stagedAppPath;
}

export function discardDownloadedApp() {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}

// 「最新の Release」ではなく main の先頭を見る。push した直後に、ビルドが終わっていないことに
// 気づかず 1 つ前の版を入れてしまわないようにするため。
function readLatestCommit() {
  const output = execFileSync("git", ["ls-remote", "--exit-code", REPO_URL, "refs/heads/main"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: withoutGitDir(process.env),
  });
  // 出力は `<oid> TAB <ref> LF` (git-ls-remote の OUTPUT)。
  return output.split("\t")[0];
}

function downloadAsset(commit, archivePath) {
  const url = `${REPO_URL}/releases/download/${releaseTag(commit)}/${ASSET_NAME}`;
  const result = spawnSync(
    "curl",
    [
      "--fail",
      // 転送先も HTTPS に限る。
      "--proto",
      "=https",
      "--location",
      "--show-error",
      process.stderr.isTTY ? "--progress-bar" : "--silent",
      "--output",
      archivePath,
      "--write-out",
      "%{http_code}",
      url,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.stdout === "404") {
    discardDownloadedApp();
    fail(
      `Yuru ${commit.slice(0, 8)} has not been built yet. Try again later, or check ${REPO_URL}/actions.`,
    );
  }
  if (result.status !== 0) {
    throw new Error(`Failed to download ${url} (curl exited with ${result.status}).`);
  }
}
