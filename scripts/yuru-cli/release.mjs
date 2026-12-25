#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { appsDir } from "./app-install.mjs";
import { fail } from "./utils.mjs";

const DOWNLOAD_URL =
  "https://github.com/jinjor/yuru/releases/latest/download/Yuru-darwin-arm64.zip";

// ダウンロードした app を、差し替えるまで置いておく場所。rename で差し替えられるよう、
// Yuru.app と同じディレクトリに置く。
const stagingDir = path.join(appsDir, ".yuru-update");
const stagedAppPath = path.join(stagingDir, "Yuru.app");

// 公開されている最新の app をダウンロードし、差し替えられる状態にする。
// 起動中の Yuru.app には触らない。
export function downloadLatestApp() {
  if (process.arch !== "arm64") {
    fail(`Yuru is built for Apple silicon only. This Node.js runs on ${process.arch}.`);
  }

  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const archivePath = path.join(stagingDir, "Yuru.zip");
    console.log("Downloading Yuru");
    downloadArchive(archivePath);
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

function downloadArchive(archivePath) {
  execFileSync(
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
      DOWNLOAD_URL,
    ],
    { stdio: "inherit" },
  );
}
