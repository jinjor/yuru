import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, test, vi, type TestContext } from "vitest";

vi.mock("../../../../src/main/infra/exec.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/exec.ts")>();
  return { ...original, exec: vi.fn(original.exec) };
});

const { exec } = await import("../../../../src/main/infra/exec.ts");
const { resolveDiffSources } = await import("../../../../src/main/services/changes/diff-source.ts");

function cleanGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.GIT_DIR;
  delete next.GIT_WORK_TREE;
  return next;
}

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, env: cleanGitEnv(process.env), stdio: "ignore" });
}

function makeRepo(t: TestContext, branch = "main"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-diff-source-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  git(["init", "-b", branch], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
  return dir;
}

function commitAll(dir: string, message: string): void {
  git(["add", "."], dir);
  git(["-c", "commit.gpgsign=false", "commit", "-m", message], dir);
}

beforeEach(() => {
  vi.mocked(exec).mockClear();
});

test("resolveDiffSources は committed 以外で基準ブランチを解決しない", async (t) => {
  const dir = makeRepo(t, "main");
  fs.writeFileSync(path.join(dir, "a.txt"), "v1\n");
  commitAll(dir, "init");
  fs.writeFileSync(path.join(dir, "a.txt"), "v2\n");
  git(["add", "a.txt"], dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "v3\n");

  for (const scope of ["staged", "unstaged", "conflicted", null] as const) {
    vi.mocked(exec).mockClear();
    await resolveDiffSources(dir, "a.txt", scope);
    const gitCalls = vi.mocked(exec).mock.calls.map(([, args]) => args.join(" "));
    assert.equal(
      gitCalls.some((args) => args.includes("merge-base") || args.includes("refs/heads/")),
      false,
      `scope=${String(scope)} should not resolve base branch, got: ${gitCalls.join(", ")}`,
    );
  }
});

test("resolveDiffSources は committed で基準ブランチが無いときエラーにする", async (t) => {
  const dir = makeRepo(t, "develop");
  fs.writeFileSync(path.join(dir, "a.txt"), "v1\n");
  commitAll(dir, "init");

  await assert.rejects(
    () => resolveDiffSources(dir, "a.txt", "committed"),
    /Base branch is unknown/,
  );
});

test("resolveDiffSources は scope ごとの比較元・現在側を返し、null は差分なしの作業ツリーにする", async (t) => {
  const dir = makeRepo(t, "main");
  fs.writeFileSync(path.join(dir, "a.txt"), "v1\n");
  commitAll(dir, "init");
  fs.writeFileSync(path.join(dir, "a.txt"), "v2\n");
  git(["add", "a.txt"], dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "v3\n");

  assert.deepEqual(await resolveDiffSources(dir, "a.txt", null), {
    original: { kind: "worktree", path: "a.txt" },
    current: { kind: "worktree", path: "a.txt" },
  });
  assert.deepEqual(await resolveDiffSources(dir, "a.txt", "staged"), {
    original: { kind: "blob", rev: "HEAD", path: "a.txt" },
    current: { kind: "index", path: "a.txt" },
  });
  assert.deepEqual(await resolveDiffSources(dir, "a.txt", "unstaged"), {
    original: { kind: "index", path: "a.txt" },
    current: { kind: "worktree", path: "a.txt" },
  });
  assert.deepEqual(await resolveDiffSources(dir, "a.txt", "conflicted"), {
    original: { kind: "blob", rev: "HEAD", path: "a.txt" },
    current: { kind: "worktree", path: "a.txt" },
  });
});
