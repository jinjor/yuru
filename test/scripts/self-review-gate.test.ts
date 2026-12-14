import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

const gateScript = path.resolve("scripts/self-review-gate.mjs");

function git(repo: string, args: string[]) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function writeFile(repo: string, relativePath: string, contents: string): void {
  const filePath = path.join(repo, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

function commitAll(repo: string, message: string) {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    message,
  ]);
}

function createRepo(t: TestContext): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-self-review-test-")));
  t.onTestFinished(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });
  git(repo, ["init", "-q"]);
  writeFile(repo, "src/a.ts", "export const a = 1;\n");
  writeFile(repo, "docs/readme.md", "# readme\n");
  commitAll(repo, "init");
  return repo;
}

function runGate(repo: string, command: string, hookInput: Record<string, unknown> = {}) {
  const result = spawnSync(process.execPath, [gateScript, command], {
    cwd: repo,
    encoding: "utf8",
    input: JSON.stringify(hookInput),
    env: { ...process.env, YURU_WORKTREE_PATH: repo },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function check(repo: string, hookInput: Record<string, unknown> = {}) {
  const stdout = runGate(repo, "check", hookInput);
  return stdout ? JSON.parse(stdout) : null;
}

test("src に変更が無ければ止めない", (t) => {
  const repo = createRepo(t);

  assert.equal(check(repo), null);
});

test("src の変更があれば一度だけ止め、同じ状態では二度止めない", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/a.ts", "export const a = 2;\n");

  const result = check(repo);

  assert.equal(result.decision, "block");
  assert.match(result.reason, /self-review/);
  assert.equal(check(repo), null);
});

test("止めた後にさらに src が変われば、もう一度止める", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/a.ts", "export const a = 2;\n");
  check(repo);
  writeFile(repo, "src/a.ts", "export const a = 3;\n");

  assert.equal(check(repo)?.decision, "block");
});

test("未追跡の新しいファイルも変更として扱う", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/b.ts", "export const b = 1;\n");

  assert.equal(check(repo)?.decision, "block");
});

test("test/e2e の変更でも止める", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "test/e2e/a.test.ts", "test();\n");

  assert.equal(check(repo)?.decision, "block");
});

test("src と test/e2e の外だけの変更では止めない", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "docs/readme.md", "# changed\n");

  assert.equal(check(repo), null);
});

test("Stop フックの続きのターンでは止めない", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/a.ts", "export const a = 2;\n");

  assert.equal(check(repo, { stop_hook_active: true }), null);
});

test("mark した後は、その後の変更だけを対象にする", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/a.ts", "export const a = 2;\n");
  runGate(repo, "mark");

  assert.equal(check(repo), null);

  writeFile(repo, "src/a.ts", "export const a = 3;\n");
  const result = check(repo);
  const diffCommand = result.reason.match(/git -C "[^"]+" diff \S+ \S+ -- src test\/e2e/)[0];
  const diff = execFileSync("sh", ["-c", diffCommand], { encoding: "utf8" });

  assert.match(diff, /-export const a = 2;/);
  assert.match(diff, /\+export const a = 3;/);
});

test("check と mark は本物の index を変えない", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/b.ts", "export const b = 1;\n");

  check(repo);
  runGate(repo, "mark");

  assert.equal(git(repo, ["status", "--porcelain"]), "?? src/b.ts");
});

test("レビュー済みの内容を commit した後、変更が無ければ止めない", (t) => {
  const repo = createRepo(t);
  writeFile(repo, "src/a.ts", "export const a = 2;\n");
  runGate(repo, "mark");
  commitAll(repo, "change");

  assert.equal(check(repo), null);
});
