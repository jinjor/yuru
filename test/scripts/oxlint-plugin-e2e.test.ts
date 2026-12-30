import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

const pluginPath = path.resolve("scripts/quality/oxlint-plugin-e2e.mjs");
const oxlintBin = path.resolve("node_modules/.bin/oxlint");

// プラグインのルールだけを有効にした設定で、1 ファイルを lint して指摘の行を返す。
function reportedLines(t: TestContext, source: string): number[] {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-oxlint-e2e-"));
  t.onTestFinished(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const configPath = path.join(directory, ".oxlintrc.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: [pluginPath],
      rules: { "yuru-e2e/no-computed-style": "error" },
    }),
  );
  const filePath = path.join(directory, "sample.test.ts");
  fs.writeFileSync(filePath, source);
  const result = spawnSync(oxlintBin, ["-c", configPath, "-f", "json", filePath], {
    encoding: "utf8",
  });
  const output = JSON.parse(result.stdout) as {
    diagnostics: { code: string; labels: { span: { line: number } }[] }[];
  };
  return output.diagnostics
    .filter((diagnostic) => diagnostic.code === "yuru-e2e(no-computed-style)")
    .map((diagnostic) => diagnostic.labels[0].span.line);
}

test("no-computed-style は toHaveCSS と getComputedStyle を指摘する", (t) => {
  const lines = reportedLines(
    t,
    [
      'import { expect } from "playwright/test";',
      'await expect(row).toHaveCSS("color", "red");',
      'await expect(row).not.toHaveCSS("color", "red");',
      "await row.evaluate((element) => getComputedStyle(element).color);",
      "await row.evaluate((element) => window.getComputedStyle(element).color);",
    ].join("\n"),
  );
  assert.deepEqual(lines, [2, 3, 4, 5]);
});

test("no-computed-style は文字列の中のテスト用ページのスクリプトを指摘しない", (t) => {
  const lines = reportedLines(
    t,
    [
      'const script = "status.textContent = getComputedStyle(status).color;";',
      'await expect(row).toHaveAccessibleDescription("Reviewed");',
    ].join("\n"),
  );
  assert.deepEqual(lines, []);
});
