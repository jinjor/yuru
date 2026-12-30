#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { packageApp } from "./package-app.mjs";
import { appsDir, ensureAppNotRunning, installApp } from "../yuru-cli/app-install.mjs";

// この checkout から Yuru.app を作り、普段使いの Yuru.app を差し替える。
// ふだんの更新は `yuru latest` で行う。これは push 前の変更を普段使いの Yuru として試したいときや、
// Release を取得できないときに使う。
ensureAppNotRunning();
fs.mkdirSync(appsDir, { recursive: true });
const packageRoot = fs.mkdtempSync(path.join(appsDir, ".yuru-package-"));
try {
  installApp(await packageApp(packageRoot));
} finally {
  fs.rmSync(packageRoot, { recursive: true, force: true });
}
