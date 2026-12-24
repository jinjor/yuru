#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fail } from "./utils.mjs";

const yuruHome = process.env.YURU_HOME ?? path.join(os.homedir(), ".yuru");
const launcherPath = path.join(yuruHome, "bin", "yuru");
export const appsDir =
  process.env.YURU_APPLICATIONS_DIR ?? path.join(os.homedir(), "Applications");
export const appPath = path.join(appsDir, "Yuru.app");
const backupAppPath = path.join(appsDir, "Yuru.app.old");
const APP_EXIT_TIMEOUT_MS = 60_000;
const APP_EXIT_POLL_INTERVAL_MS = 250;

function findRunningApp() {
  const processList = execFileSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const executablePath = path.join(appPath, "Contents", "MacOS");
  return (
    processList
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.includes(executablePath)) ?? null
  );
}

export function ensureAppNotRunning() {
  if (findRunningApp()) {
    fail("Yuru.app is running. Quit Yuru and try again.");
  }
}

// Yuru 自身が終了してから差し替えるため、その終了を待つ。Yuru が終了要求を受けてから
// PTY と子プロセスを片付けるまでに少しかかるので、消えるまで見に行く。
export async function waitForAppToExit() {
  const deadline = Date.now() + APP_EXIT_TIMEOUT_MS;
  while (findRunningApp()) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Yuru.app is still running after ${Math.round(APP_EXIT_TIMEOUT_MS / 1000)}s.`,
      );
    }
    await delay(APP_EXIT_POLL_INTERVAL_MS);
  }
}

// 用意した app を `~/Applications/Yuru.app` に置き、`yuru` コマンドも同じ版にする。
// stagedAppPath は rename で移せるよう、appsDir と同じボリュームに置いておくこと。
export function installApp(stagedAppPath) {
  replaceInstalledApp(stagedAppPath);
  updateLauncher();
}

function replaceInstalledApp(stagedAppPath) {
  // Electron のアーカイブではアプリバンドル直下のタイムスタンプが 1980 年に正規化されている。
  // LaunchServices はこのタイムスタンプを見てアイコン等のキャッシュ更新を判断するため、
  // 正規の配置先へ移す前に完成したバンドルへ現在時刻を刻む。
  const installedAt = new Date();
  fs.utimesSync(stagedAppPath, installedAt, installedAt);

  fs.rmSync(backupAppPath, { recursive: true, force: true });

  if (!fs.existsSync(appPath)) {
    fs.renameSync(stagedAppPath, appPath);
    return;
  }

  fs.renameSync(appPath, backupAppPath);
  try {
    fs.renameSync(stagedAppPath, appPath);
    fs.rmSync(backupAppPath, { recursive: true, force: true });
  } catch (error) {
    if (fs.existsSync(backupAppPath) && !fs.existsSync(appPath)) {
      fs.renameSync(backupAppPath, appPath);
    }
    throw error;
  }
}

function updateLauncher() {
  const nextLauncherPath = `${launcherPath}.new`;
  fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
  try {
    fs.copyFileSync(
      path.join(appPath, "Contents", "Resources", "app", "bin", "yuru"),
      nextLauncherPath,
    );
    fs.chmodSync(nextLauncherPath, 0o755);
    fs.renameSync(nextLauncherPath, launcherPath);
  } finally {
    fs.rmSync(nextLauncherPath, { force: true });
  }
}
