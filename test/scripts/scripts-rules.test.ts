import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import { checkTargetRules } from "../../scripts/quality/lint/check.mjs";
import { loadProject } from "../../scripts/quality/lint/project.mjs";

const checkLintCli = path.resolve("scripts/quality/lint/check.mjs");

function createScriptsTree(t: TestContext, files: Record<string, string>): string {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-scripts-rules-"));
  t.onTestFinished(() => {
    fs.rmSync(rootDirectory, { recursive: true, force: true });
  });
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(rootDirectory, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  return rootDirectory;
}

function violationsOf(rootDirectory: string, ruleId: string): string[] {
  const result = checkTargetRules(loadProject(rootDirectory), "scripts").find(
    ({ rule }) => rule.id === ruleId,
  );
  assert.ok(result);
  return result.violations;
}

test("scripts 直下のファイルや未登録のカテゴリフォルダを違反にする", (t) => {
  const root = createScriptsTree(t, {
    "loose.mjs": "export const x = 1;\n",
    "misc/helper.mjs": "export const h = 1;\n",
    "yuru-cli/index.mjs": "export const ok = 1;\n",
    "quality/check.mjs": "export const ok = 1;\n",
  });

  assert.deepEqual(violationsOf(root, "scripts-categories"), [
    "loose.mjs: is placed directly under scripts/",
    "misc: is not a registered scripts category",
  ]);
});

test("カテゴリ間では許可された方向以外の import と scripts の外への相対 import を違反にする", (t) => {
  const root = createScriptsTree(t, {
    "yuru-cli/utils.mjs": "export const u = 1;\n",
    "yuru-cli/index.mjs": [
      'import { u } from "./utils.mjs";',
      'import { a } from "../quality/a.mjs";',
      'import { outside } from "../../src/shared/result.js";',
      "export const y = [u, a, outside];",
      "",
    ].join("\n"),
    "quality/a.mjs": "export const a = 1;\n",
    "quality/b.mjs":
      'import { a } from "./a.mjs";\nimport { u } from "../yuru-cli/utils.mjs";\nexport const b = [a, u];\n',
    "release/pkg.mjs":
      'import { u } from "../yuru-cli/utils.mjs";\nimport { a } from "../quality/a.mjs";\nexport const p = [u, a];\n',
  });

  assert.deepEqual(violationsOf(root, "scripts-category-boundaries"), [
    "quality/b.mjs: imports yuru-cli/utils.mjs",
    "release/pkg.mjs: imports quality/a.mjs",
    "yuru-cli/index.mjs: imports ../../src/shared/result.js",
    "yuru-cli/index.mjs: imports quality/a.mjs",
  ]);
});

test("yuru-cli は Node 標準モジュールと dependencies のパッケージだけを import できる", (t) => {
  const repoRoot = createScriptsTree(t, {
    "package.json": JSON.stringify({
      dependencies: { yaml: "^2.0.0" },
      devDependencies: { "oxc-parser": "^0.143.0" },
    }),
    "scripts/yuru-cli/index.mjs": [
      'import fs from "node:fs";',
      'import { parse } from "yaml";',
      'import { parseSync } from "oxc-parser";',
      'import { unknown } from "unlisted-pkg/sub";',
      "export const all = [fs, parse, parseSync, unknown];",
      "",
    ].join("\n"),
    "scripts/quality/tool.mjs":
      'import { parseSync } from "oxc-parser";\nexport const q = parseSync;\n',
  });

  assert.deepEqual(violationsOf(path.join(repoRoot, "scripts"), "yuru-cli-runtime-dependencies"), [
    "yuru-cli/index.mjs: imports oxc-parser, which is not in dependencies",
    "yuru-cli/index.mjs: imports unlisted-pkg, which is not in dependencies",
  ]);
});

test("yuru-cli のコード本体の日本語を違反にし、コメントの日本語は許す", (t) => {
  const root = createScriptsTree(t, {
    "yuru-cli/ok.mjs": [
      "// 日本語の説明コメント",
      'export const message = "Updated successfully.";',
      "",
    ].join("\n"),
    "yuru-cli/ng.mjs": [
      "// コメントは許可",
      'export const message = "更新に失敗しました";',
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "yuru-cli-no-japanese"), [
    "yuru-cli/ng.mjs: contains Japanese text at line 2",
  ]);
});

test("scripts 配下の兄弟ディレクトリ間の循環依存を違反にする", (t) => {
  const root = createScriptsTree(t, {
    "quality/alpha/index.mjs": 'import { beta } from "../beta/index.mjs";\nexport { beta };\n',
    "quality/beta/index.mjs": 'import { alpha } from "../alpha/index.mjs";\nexport { alpha };\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "quality/alpha/index.mjs: imports quality/beta/index.mjs (sibling directory cycle: alpha -> beta -> alpha)",
    "quality/beta/index.mjs: imports quality/alpha/index.mjs (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("CLI は違反があると終了コード 1 でルール内容と対象を表示する", (t) => {
  const root = createScriptsTree(t, {
    "scripts/loose.mjs": "export const x = 1;\n",
  });

  const result = spawnSync(process.execPath, [checkLintCli, "--root", root], { encoding: "utf8" });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[scripts-categories\]/);
  assert.match(result.stderr, /scripts\/loose\.mjs: is placed directly under scripts\//);
});
