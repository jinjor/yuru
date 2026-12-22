#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { pruneRendererBuild } from "./prune-renderer-build.mjs";

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appsDir = process.env.YURU_APPLICATIONS_DIR ?? path.join(os.homedir(), "Applications");
const finalAppPath = path.join(appsDir, "Yuru.app");
const backupAppPath = path.join(appsDir, "Yuru.app.old");
const packageVersion = JSON.parse(
  fs.readFileSync(path.join(repoDir, "package.json"), "utf8"),
).version;
const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : process.arch;

// checksums を明示しないと、Electron の zip がキャッシュ済みでも毎回 @electron/get が
// GitHub から SHASUMS256.txt を取得しようとし、GitHub へ直接つなげない環境では
// パッケージ化に失敗する。Electron 同梱のファイルで検証すれば、zip キャッシュ後はオフラインで動く。
const electronChecksums = JSON.parse(
  fs.readFileSync(path.join(repoDir, "node_modules", "electron", "checksums.json"), "utf8"),
);

// @electron/packager の ignore パターンは "/src/main.ts" のようなルート相対パスに当たる。
// 先頭を固定して、プロジェクト直下のエントリだけを除外する。
const ignorePatterns = [
  /^\/\.claude(?:$|\/)/,
  /^\/\.git(?:$|\/)/,
  /^\/\.npmrc$/,
  /^\/assets(?:$|\/)/,
  /^\/\.yuru(?:$|\/)/,
  /^\/bin(?:$|\/)/,
  /^\/docs(?:$|\/)/,
  /^\/src(?:$|\/)/,
  /^\/install\.sh$/,
  /^\/scripts(?:$|\/)/,
  /^\/tsconfig\.json$/,
  /^\/vite\.config\.mts$/,
  /^\/AGENTS\.md$/,
  /^\/CLAUDE\.md$/,
  /^\/\.oxfmtrc\.json$/,
];

function ensureMacOS() {
  if (process.platform !== "darwin") {
    throw new Error("Local app packaging is currently supported on macOS only.");
  }
}

function ensureBuildOutput() {
  const mainEntry = path.join(repoDir, "dist", "main", "index.js");
  if (!fs.existsSync(mainEntry)) {
    throw new Error("Build output is missing. Run `npm run build` first.");
  }
}

function stageReplacement(stagedAppPath) {
  // Electron のアーカイブではアプリバンドル直下のタイムスタンプが 1980 年に正規化されている。
  // LaunchServices はこのタイムスタンプを見てアイコン等のキャッシュ更新を判断するため、
  // 正規の配置先へ移す前に完成したバンドルへ現在時刻を刻む。
  const installedAt = new Date();
  fs.utimesSync(stagedAppPath, installedAt, installedAt);

  fs.rmSync(backupAppPath, { recursive: true, force: true });

  if (!fs.existsSync(finalAppPath)) {
    fs.renameSync(stagedAppPath, finalAppPath);
    return;
  }

  fs.renameSync(finalAppPath, backupAppPath);
  try {
    fs.renameSync(stagedAppPath, finalAppPath);
    fs.rmSync(backupAppPath, { recursive: true, force: true });
  } catch (error) {
    if (fs.existsSync(backupAppPath) && !fs.existsSync(finalAppPath)) {
      fs.renameSync(backupAppPath, finalAppPath);
    }
    throw error;
  }
}

async function main() {
  ensureMacOS();
  ensureBuildOutput();
  fs.mkdirSync(appsDir, { recursive: true });
  const packageRoot = fs.mkdtempSync(path.join(appsDir, ".yuru-package-"));

  try {
    const outputs = await packager({
      dir: repoDir,
      name: "Yuru",
      appBundleId: "dev.jinjor.yuru",
      appCategoryType: "public.app-category.developer-tools",
      appVersion: packageVersion,
      arch,
      icon: path.join(repoDir, "assets", "icon.icns"),
      overwrite: true,
      out: packageRoot,
      platform: "darwin",
      prune: true,
      quiet: true,
      ignore: ignorePatterns,
      download: { checksums: electronChecksums },
      // @electron/packager 20 は既定で asar を有効にするが、既定の展開ルールは "*.node" だけ。
      // node-pty には拡張子なしの実行ファイル "spawn-helper" も実ファイルシステム上に必要で、
      // app.asar の中に閉じ込められると端末の起動がすべて posix_spawn ENOENT で失敗する。
      asar: false,
    });

    const stagedRootPath = outputs[0];
    const stagedAppPath = stagedRootPath ? path.join(stagedRootPath, "Yuru.app") : "";
    if (!stagedAppPath || !fs.existsSync(stagedAppPath)) {
      throw new Error("Packager did not produce Yuru.app.");
    }

    const packagedCliDir = path.join(
      stagedAppPath,
      "Contents",
      "Resources",
      "app",
      "scripts",
      "yuru-cli",
    );
    fs.mkdirSync(path.dirname(packagedCliDir), { recursive: true });
    fs.cpSync(path.join(repoDir, "scripts", "yuru-cli"), packagedCliDir, {
      recursive: true,
    });

    pruneRendererBuild(
      path.join(stagedAppPath, "Contents", "Resources", "app", "dist", "renderer"),
      { removeManifest: true },
    );
    stageReplacement(stagedAppPath);
  } finally {
    fs.rmSync(packageRoot, { recursive: true, force: true });
  }
}

await main();
