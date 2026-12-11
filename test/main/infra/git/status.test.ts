import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const originalExecModule = await vi.importActual<
  typeof import("../../../../src/main/infra/exec.ts")
>("../../../../src/main/infra/exec.ts");
vi.mock("../../../../src/main/infra/exec.ts", () => ({
  ...originalExecModule,
  exec: vi.fn(originalExecModule.exec),
}));

const { exec } = await import("../../../../src/main/infra/exec.ts");
const { getGitPathStates } = await import("../../../../src/main/infra/git/status.ts");

function stubPorcelainStatus(porcelainOutput: string): void {
  vi.mocked(exec).mockImplementation(async (cmd, args) => {
    if (cmd === "git" && args[0] === "status") {
      return porcelainOutput;
    }
    return "";
  });
}

beforeEach(() => {
  vi.mocked(exec).mockImplementation(originalExecModule.exec);
});

test("getGitPathStates は staged と unstaged を分けて解釈する", async () => {
  stubPorcelainStatus("M  src/app.ts\0");
  assert.deepEqual((await getGitPathStates("/repo"))[0], {
    path: "src/app.ts",
    indexStatus: "M",
    worktreeStatus: "",
    conflicted: false,
    ignored: false,
  });

  stubPorcelainStatus(" M src/app.ts\0");
  assert.deepEqual((await getGitPathStates("/repo"))[0], {
    path: "src/app.ts",
    indexStatus: "",
    worktreeStatus: "M",
    conflicted: false,
    ignored: false,
  });

  stubPorcelainStatus("MM src/app.ts\0");
  assert.deepEqual((await getGitPathStates("/repo"))[0], {
    path: "src/app.ts",
    indexStatus: "M",
    worktreeStatus: "M",
    conflicted: false,
    ignored: false,
    combinedLineStat: undefined,
  });
});

test("getGitPathStates は untracked と ignored を特別扱いする", async () => {
  stubPorcelainStatus("?? notes/todo.md\0");
  assert.deepEqual((await getGitPathStates("/repo"))[0], {
    path: "notes/todo.md",
    indexStatus: "",
    worktreeStatus: "??",
    conflicted: false,
    ignored: false,
  });

  stubPorcelainStatus("!! dist/app.js\0");
  assert.deepEqual((await getGitPathStates("/repo"))[0], {
    path: "dist/app.js",
    indexStatus: "",
    worktreeStatus: "",
    conflicted: false,
    ignored: true,
  });
});

test("getGitPathStates は rename の移動先 path を使う", async () => {
  stubPorcelainStatus("R  new/name.ts\0old/name.ts\0");
  assert.deepEqual((await getGitPathStates("/repo"))[0], {
    path: "new/name.ts",
    indexStatus: "R",
    worktreeStatus: "",
    conflicted: false,
    ignored: false,
  });
});

test("getGitPathStates は unmerged な status を conflicted として解釈する", async () => {
  for (const rawStatus of ["DD", "AU", "UD", "UA", "DU", "AA", "UU"]) {
    stubPorcelainStatus(`${rawStatus} src/app.ts\0`);
    assert.deepEqual((await getGitPathStates("/repo"))[0], {
      path: "src/app.ts",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: true,
      ignored: false,
    });
  }
});

test("getGitPathStates は日本語のパスをクォートせずに扱う", async () => {
  stubPorcelainStatus("!! メモ/日本語.md\0?? 新規.txt\0");
  assert.deepEqual(await getGitPathStates("/repo"), [
    {
      path: "メモ/日本語.md",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: false,
      ignored: true,
    },
    { path: "新規.txt", indexStatus: "", worktreeStatus: "??", conflicted: false, ignored: false },
  ]);
});

test("両方の層に変更がある場合の合算行数は、HEAD と作業ツリーを比較する", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-combined-stats-"));
  t.onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "original\n");
  git("add", ".");
  git("commit", "-m", "initial");
  fs.writeFileSync(file, "staged\n");
  git("add", ".");
  fs.writeFileSync(file, "original\n");
  let [state] = await getGitPathStates(cwd);
  assert.deepEqual(state.stagedLineStat, { added: 1, deleted: 1 });
  assert.deepEqual(state.unstagedLineStat, { added: 1, deleted: 1 });
  assert.equal(state.combinedLineStat, undefined);
  fs.writeFileSync(file, "current\nextra\n");
  [state] = await getGitPathStates(cwd);
  assert.deepEqual(state.combinedLineStat, { added: 2, deleted: 1 });
});

test("初回 commit 前の staged + unstaged の合算行数は作業ツリーの行数になる", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-unborn-stats-"));
  t.onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init"], { cwd, stdio: "pipe" });
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "staged\n");
  execFileSync("git", ["add", "."], { cwd, stdio: "pipe" });
  fs.writeFileSync(file, "current\nextra\n");
  const [state] = await getGitPathStates(cwd);
  assert.deepEqual(state.combinedLineStat, { added: 2, deleted: 0 });
});
