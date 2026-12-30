#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packager } from "@electron/packager";
import { pruneRendererBuild } from "./prune-renderer-build.mjs";

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const packageVersion = JSON.parse(
  fs.readFileSync(path.join(repoDir, "package.json"), "utf8"),
).version;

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
  /^\/docs(?:$|\/)/,
  /^\/src(?:$|\/)/,
  /^\/install\.sh$/,
  /^\/scripts(?:$|\/)/,
  /^\/tsconfig\.json$/,
  /^\/vite(?:\.mobile)?\.config\.mts$/,
  /^\/AGENTS\.md$/,
  /^\/CLAUDE\.md$/,
  /^\/\.oxfmtrc\.json$/,
];

function ensureBuildOutput() {
  const mainEntry = path.join(repoDir, "dist", "main", "index.js");
  if (!fs.existsSync(mainEntry)) {
    throw new Error("Build output is missing. Run `npm run build` first.");
  }
}

// 署名を付け直す前の Yuru.app を outDir の下に作り、その path を返す。
// Release の検証 (verify-release.mjs) が Linux で同じものを組み立てるので、macOS にしかないものは使わない。
export async function assembleApp(outDir, arch) {
  ensureBuildOutput();
  const outputs = await packager({
    dir: repoDir,
    name: "Yuru",
    appBundleId: "dev.jinjor.yuru",
    appCategoryType: "public.app-category.developer-tools",
    appVersion: packageVersion,
    arch,
    icon: path.join(repoDir, "assets", "icon.icns"),
    overwrite: true,
    out: outDir,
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

  const packagedDir = outputs[0];
  const packagedAppPath = packagedDir ? path.join(packagedDir, "Yuru.app") : "";
  if (!packagedAppPath || !fs.existsSync(packagedAppPath)) {
    throw new Error("Packager did not produce Yuru.app.");
  }

  const packagedCliDir = path.join(
    packagedAppPath,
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
    path.join(packagedAppPath, "Contents", "Resources", "app", "dist", "renderer"),
    { removeManifest: true },
  );
  return packagedAppPath;
}

// 配布できる Yuru.app を outDir の下に作り、その path を返す。
// 署名の検証に通る状態で配れるよう、中身をすべて揃えてから ad-hoc 署名を付け直す
// (packager が残すのは Electron の実行ファイルだけに付いた署名で、bundle としては壊れている)。
export async function packageApp(outDir) {
  if (process.platform !== "darwin") {
    throw new Error("Yuru.app can be signed on macOS only.");
  }
  const packagedAppPath = await assembleApp(outDir, process.arch);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", packagedAppPath], {
    stdio: "inherit",
  });
  execFileSync("codesign", ["--verify", "--deep", "--strict", packagedAppPath], {
    stdio: "inherit",
  });
  return packagedAppPath;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  if (process.argv.length !== 3) {
    throw new Error("Usage: node scripts/release/package-app.mjs <out-dir>");
  }
  console.log(await packageApp(path.resolve(process.argv[2])));
}
