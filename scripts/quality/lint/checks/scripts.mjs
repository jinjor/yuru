// scripts 向け独自 lint ルールの check 実装。メタ情報は ../rules.mjs にある。

import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { isUnder, topDirectory } from "../project.mjs";

const SCRIPT_CATEGORIES = new Set(["yuru-cli", "quality", "release"]);

const ALLOWED_CATEGORY_IMPORTS = new Map([
  ["yuru-cli", new Set(["yuru-cli"])],
  ["quality", new Set(["quality"])],
  ["release", new Set(["release", "yuru-cli"])],
]);

const JAPANESE_CHARACTER = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

function packageName(specifier) {
  if (specifier.startsWith(".")) {
    return null;
  }
  const bare = specifier.replace(/^node:/, "");
  const parts = bare.split("/");
  return bare.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function loadRuntimeDependencies(scriptsRoot) {
  const packageJsonPath = path.join(path.dirname(scriptsRoot), "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    return new Set();
  }
  const manifest = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  return new Set(Object.keys(manifest.dependencies ?? {}));
}

function stripCommentsKeepingLines(text, comments) {
  if (comments.length === 0) {
    return text;
  }
  const sorted = [...comments].sort((a, b) => a.start - b.start);
  let cursor = 0;
  let result = "";
  for (const comment of sorted) {
    if (comment.start < cursor) {
      continue;
    }
    result += text.slice(cursor, comment.start);
    result += text.slice(comment.start, comment.end).replace(/[^\n]/g, " ");
    cursor = comment.end;
  }
  result += text.slice(cursor);
  return result;
}

export const scriptsChecks = {
  "scripts-categories"(project) {
    const violations = [];
    for (const entry of fs.readdirSync(project.root, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") {
        continue;
      }
      if (!entry.isDirectory()) {
        violations.push({ file: entry.name, detail: "is placed directly under scripts/" });
      } else if (!SCRIPT_CATEGORIES.has(entry.name)) {
        violations.push({ file: entry.name, detail: "is not a registered scripts category" });
      }
    }
    return violations;
  },
  "scripts-category-boundaries"(project) {
    const violations = [];
    for (const { file, imports } of project.files) {
      const fromCategory = topDirectory(file);
      if (!ALLOWED_CATEGORY_IMPORTS.has(fromCategory)) {
        continue;
      }
      const allowed = ALLOWED_CATEGORY_IMPORTS.get(fromCategory);
      for (const { specifier, target } of imports) {
        if (!specifier.startsWith(".")) {
          continue;
        }
        if (!target) {
          violations.push({ file, detail: `imports ${specifier}` });
          continue;
        }
        const toCategory = topDirectory(target);
        if (!allowed.has(toCategory)) {
          violations.push({ file, detail: `imports ${target}` });
        }
      }
    }
    return violations;
  },
  "yuru-cli-runtime-dependencies"(project) {
    const runtimeDependencies = loadRuntimeDependencies(project.root);
    const violations = [];
    for (const { file, imports } of project.files) {
      if (!isUnder(file, "yuru-cli")) {
        continue;
      }
      const reported = new Set();
      for (const { specifier, target } of imports) {
        if (target !== null || specifier.startsWith(".") || isBuiltin(specifier)) {
          continue;
        }
        const pkg = packageName(specifier);
        if (!pkg || reported.has(pkg) || runtimeDependencies.has(pkg)) {
          continue;
        }
        reported.add(pkg);
        violations.push({ file, detail: `imports ${pkg}, which is not in dependencies` });
      }
    }
    return violations;
  },
  "yuru-cli-no-japanese"(project) {
    const violations = [];
    for (const { file, text, parseResult } of project.files) {
      if (!isUnder(file, "yuru-cli")) {
        continue;
      }
      const codeOnly = stripCommentsKeepingLines(text, parseResult.comments);
      const lines = codeOnly.split("\n");
      for (let index = 0; index < lines.length; index++) {
        if (JAPANESE_CHARACTER.test(lines[index])) {
          violations.push({ file, detail: `contains Japanese text at line ${index + 1}` });
        }
      }
    }
    return violations;
  },
};
