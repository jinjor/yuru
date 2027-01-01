// scripts 配下の構造の決まりの表。check-scripts.mjs がこの表を検査する。
// 各決まりは、違反を { file, detail } の配列で返す。file は scripts ディレクトリからの相対パス。

import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { siblingDirectoryCyclesRule, violationKey } from "./structure-rules.mjs";

const SCRIPT_CATEGORIES = new Set(["yuru-cli", "quality", "release"]);

const ALLOWED_CATEGORY_IMPORTS = new Map([
  ["yuru-cli", new Set(["yuru-cli"])],
  ["quality", new Set(["quality"])],
  ["release", new Set(["release", "yuru-cli"])],
]);

const JAPANESE_CHARACTER = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

function isUnder(file, directory) {
  return file.startsWith(`${directory}/`);
}

function topDirectory(file) {
  return file.split("/")[0];
}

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

export const scriptsRules = [
  {
    id: "scripts-categories",
    rule: "scripts 直下にファイルを置かず、登録済みのカテゴリフォルダのいずれかに入れる。",
    reason: "役割の違うスクリプトが scripts 直下に平置きされて混ざるのを防ぐ。",
    fix: "スクリプトの役割に合うカテゴリフォルダへ移す。カテゴリは勝手に追加せず、どのカテゴリにも当てはまらないものが出てきた場合はユーザーに相談する。",
    check(project) {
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
  },
  {
    id: "scripts-category-boundaries",
    rule: "scripts のカテゴリ間では、許可された方向以外の import と scripts の外への相対 import をしない。",
    reason:
      "カテゴリ同士の責務が絡み合うのを防ぎ、同梱されない開発用スクリプトへの依存や循環を防ぐ。",
    fix: "同じカテゴリ内で完結させるか、共通処理が必要なら適切なカテゴリへ移す。",
    check(project) {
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
  },
  {
    id: "yuru-cli-runtime-dependencies",
    rule: "scripts/yuru-cli は Node 標準モジュールと package.json の dependencies 以外のパッケージを import しない。",
    reason:
      "Yuru.app のパッケージ化では devDependencies が除かれるため、それ以外のパッケージに依存すると配布先で動かなくなる。",
    fix: "Node 標準モジュールで書くか、必要なパッケージを package.json の dependencies に移す。",
    check(project) {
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
  },
  {
    id: "yuru-cli-no-japanese",
    rule: "scripts/yuru-cli のコード本体（コメントを除く）に日本語（ひらがな・カタカナ・漢字）を書かない。",
    reason:
      "yuru-cli はユーザーやエージェントに直接出力する本番 CLI であり、出力メッセージやエラー文言は英語で統一している。",
    fix: "該当箇所の日本語を英語に書き換える。",
    check(project) {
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
  },
  siblingDirectoryCyclesRule,
];

export function checkScriptsRules(project) {
  return scriptsRules.map((rule) => ({
    rule,
    violations: [...new Set(rule.check(project).map(violationKey))].sort(),
  }));
}
