#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appPath, ensureAppNotRunning, installApp, waitForAppToExit } from "./app-install.mjs";
import { discardDownloadedApp, downloadedAppPath, downloadLatestApp } from "./release.mjs";
import { fail, withoutGitDir } from "./utils.mjs";

const yuruHome = process.env.YURU_HOME ?? path.join(os.homedir(), ".yuru");
const metadataPath = process.env.YURU_METADATA_PATH ?? path.join(yuruHome, "metadata.json");
const DOWNLOAD_FLAG = "--download";
const REPLACE_APP_FLAG = "--replace-app";

function ensureMacOS() {
  if (process.platform !== "darwin") {
    fail("Yuru is currently supported on macOS only.");
  }
}

function ensureAppExists() {
  if (!fs.existsSync(appPath)) {
    fail("Yuru.app is not installed yet. See https://github.com/jinjor/yuru#readme to install it.");
  }
}

function launchApp() {
  execFileSync("open", ["-na", appPath], { stdio: "inherit" });
}

export function openApp() {
  ensureMacOS();
  ensureAppExists();
  launchApp();
}

function parseMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("Yuru metadata must be a JSON object.");
  }
  if (value.repos === undefined) {
    return { ...value, repos: [] };
  }
  if (!Array.isArray(value.repos)) {
    fail("Yuru metadata `repos` must be an array.");
  }
  for (const repo of value.repos) {
    if (
      !repo ||
      typeof repo !== "object" ||
      Array.isArray(repo) ||
      typeof repo.id !== "string" ||
      typeof repo.repoPath !== "string"
    ) {
      fail("Yuru metadata repo entries must have string id and repoPath.");
    }
  }
  return value;
}

function loadMetadata() {
  if (!fs.existsSync(metadataPath)) {
    return { repos: [] };
  }
  return parseMetadata(JSON.parse(fs.readFileSync(metadataPath, "utf8")));
}

function saveMetadata(metadata) {
  fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
  fs.writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
}

function resolveRepoRoot(directory) {
  const cwd = path.resolve(directory);
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: withoutGitDir(process.env),
    }).trim();
  } catch {
    fail(`Not a directory inside a Git repository: ${cwd}`);
  }
}

export function addRepo(args) {
  if (args.length !== 1) {
    fail("Usage: yuru add <directory>");
  }

  const repoPath = resolveRepoRoot(args[0]);
  const metadata = loadMetadata();
  const existingRepo = metadata.repos.find((repo) => repo.repoPath === repoPath);
  if (existingRepo) {
    console.log(`Already added: ${existingRepo.repoPath}`);
    return;
  }

  metadata.repos.push({
    id: crypto.randomUUID(),
    repoPath,
  });
  saveMetadata(metadata);
  console.log(`Added: ${repoPath}`);
}

export async function latest(args) {
  ensureMacOS();
  if (args.length === 0) {
    ensureAppNotRunning();
    downloadLatestApp();
    installDownloadedApp();
    return;
  }
  // 更新の前半。Yuru.app が起動していても安全に走る (ダウンロードして確かめるだけ)。
  // Yuru の画面からの更新は、まずこれを実行する。
  if (args.length === 1 && args[0] === DOWNLOAD_FLAG) {
    downloadLatestApp();
    return;
  }
  if (args.length === 1 && args[0] === REPLACE_APP_FLAG) {
    await replaceApp();
    return;
  }
  fail("Usage: yuru latest");
}

// 更新の後半。Yuru の終了後に、切り離されたプロセスとして走る。
// 差し替えに失敗しても Yuru が手元に戻るよう、成否にかかわらず最後に起動し直す
// (installApp は差し替えに失敗すると旧 app を書き戻すので、戻るのは旧版)。
async function replaceApp() {
  try {
    await waitForAppToExit();
    installDownloadedApp();
  } finally {
    launchApp();
  }
}

function installDownloadedApp() {
  installApp(downloadedAppPath());
  discardDownloadedApp();
}
