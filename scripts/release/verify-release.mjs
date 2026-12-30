#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assembleApp } from "./package-app.mjs";

// 手元でビルドした Yuru.app が、この checkout のソースから作ったものかを確かめる。
// 同じ手順でもう一度組み立てて、中身を比べる。CI の Linux で動かす。

const appDir = path.join("Contents", "Resources", "app");

// Mach-O の先頭 4 バイト (64 bit と universal binary)。mach-o/loader.h と mach-o/fat.h の magic。
const machOMagics = new Set(["cffaedfe", "cafebabe"]);

function isMachO(content) {
  return machOMagics.has(content.subarray(0, 4).toString("hex"));
}

function listEntries(root, directory = "") {
  return fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.join(directory, entry.name);
    return entry.isDirectory() ? listEntries(root, relativePath) : [relativePath];
  });
}

function isSignature(relativePath) {
  return relativePath.split(path.sep).includes("_CodeSignature");
}

function isSameEntry(expectedPath, actualPath, relativePath) {
  const expectedStat = fs.lstatSync(expectedPath);
  const actualStat = fs.lstatSync(actualPath);
  if (expectedStat.isSymbolicLink() || actualStat.isSymbolicLink()) {
    return (
      expectedStat.isSymbolicLink() &&
      actualStat.isSymbolicLink() &&
      fs.readlinkSync(expectedPath) === fs.readlinkSync(actualPath)
    );
  }
  if ((expectedStat.mode & 0o111) !== (actualStat.mode & 0o111)) {
    return false;
  }
  const expected = fs.readFileSync(expectedPath);
  const actual = fs.readFileSync(actualPath);
  if (expected.equals(actual)) {
    return true;
  }
  // Electron の実行ファイルは、署名を付け直すと中身が変わる。Linux では同じ署名を作れないので比べない。
  // Electron のバージョンの違いは、隣の Info.plist の違いとして見つかる。
  return !relativePath.startsWith(appDir + path.sep) && isMachO(expected) && isMachO(actual);
}

// 署名によるもの以外の違いを返す。
export function findAppDifferences(expectedApp, actualApp) {
  const expected = new Set(listEntries(expectedApp));
  const actual = new Set(listEntries(actualApp));
  const differences = [];
  for (const relativePath of new Set([...expected, ...actual])) {
    if (isSignature(relativePath)) {
      continue;
    }
    if (!actual.has(relativePath)) {
      differences.push(`missing: ${relativePath}`);
    } else if (!expected.has(relativePath)) {
      differences.push(`unexpected: ${relativePath}`);
    } else if (
      !isSameEntry(
        path.join(expectedApp, relativePath),
        path.join(actualApp, relativePath),
        relativePath,
      )
    ) {
      differences.push(`changed: ${relativePath}`);
    }
  }
  return differences.sort();
}

async function verifyRelease(archivePath) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-verify-"));
  try {
    const releasedDir = path.join(workDir, "released");
    execFileSync("unzip", ["-q", archivePath, "-d", releasedDir], { stdio: "inherit" });
    const expectedApp = await assembleApp(path.join(workDir, "expected"), "arm64");
    const releasedEntries = fs.readdirSync(releasedDir);
    if (releasedEntries.length !== 1 || releasedEntries[0] !== "Yuru.app") {
      throw new Error(`The archive must contain only Yuru.app: ${releasedEntries.join(", ")}`);
    }
    const differences = findAppDifferences(expectedApp, path.join(releasedDir, "Yuru.app"));
    if (differences.length > 0) {
      const shown = differences.slice(0, 50).join("\n");
      throw new Error(
        `Yuru.app does not match this commit (${differences.length} differences):\n${shown}`,
      );
    }
    console.log("Yuru.app matches this commit.");
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  if (process.argv.length !== 3) {
    throw new Error(`Usage: node ${path.basename(fileURLToPath(import.meta.url))} <Yuru.app zip>`);
  }
  await verifyRelease(path.resolve(process.argv[2]));
}
