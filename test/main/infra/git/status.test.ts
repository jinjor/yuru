import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const originalExecModule = await vi.importActual<
  typeof import("../../../../src/main/infra/exec.ts")
>("../../../../src/main/infra/exec.ts");
vi.mock("../../../../src/main/infra/exec.ts", () => ({
  ...originalExecModule,
  exec: vi.fn(originalExecModule.exec),
}));

const { exec } = await import("../../../../src/main/infra/exec.ts");
const { readGitStatus } = await import("../../../../src/main/infra/git/status.ts");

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

test("readGitStatus は staged と unstaged を分けて解釈する", async () => {
  stubPorcelainStatus("M  src/app.ts\0");
  assert.deepEqual((await readGitStatus("/repo"))[0], {
    path: "src/app.ts",
    indexStatus: "M",
    worktreeStatus: "",
    conflicted: false,
    ignored: false,
  });

  stubPorcelainStatus(" M src/app.ts\0");
  assert.deepEqual((await readGitStatus("/repo"))[0], {
    path: "src/app.ts",
    indexStatus: "",
    worktreeStatus: "M",
    conflicted: false,
    ignored: false,
  });

  stubPorcelainStatus("MM src/app.ts\0");
  assert.deepEqual((await readGitStatus("/repo"))[0], {
    path: "src/app.ts",
    indexStatus: "M",
    worktreeStatus: "M",
    conflicted: false,
    ignored: false,
  });
});

test("readGitStatus は untracked と ignored を特別扱いする", async () => {
  stubPorcelainStatus("?? notes/todo.md\0");
  assert.deepEqual((await readGitStatus("/repo"))[0], {
    path: "notes/todo.md",
    indexStatus: "",
    worktreeStatus: "??",
    conflicted: false,
    ignored: false,
  });

  stubPorcelainStatus("!! dist/app.js\0");
  assert.deepEqual((await readGitStatus("/repo"))[0], {
    path: "dist/app.js",
    indexStatus: "",
    worktreeStatus: "",
    conflicted: false,
    ignored: true,
  });
});

test("readGitStatus は rename の移動先 path を使う", async () => {
  stubPorcelainStatus("R  new/name.ts\0old/name.ts\0");
  assert.deepEqual((await readGitStatus("/repo"))[0], {
    path: "new/name.ts",
    indexStatus: "R",
    worktreeStatus: "",
    conflicted: false,
    ignored: false,
  });
});

test("readGitStatus は unmerged な status を conflicted として解釈する", async () => {
  for (const rawStatus of ["DD", "AU", "UD", "UA", "DU", "AA", "UU"]) {
    stubPorcelainStatus(`${rawStatus} src/app.ts\0`);
    assert.deepEqual((await readGitStatus("/repo"))[0], {
      path: "src/app.ts",
      indexStatus: "",
      worktreeStatus: "",
      conflicted: true,
      ignored: false,
    });
  }
});

test("readGitStatus は日本語のパスをクォートせずに扱う", async () => {
  stubPorcelainStatus("!! メモ/日本語.md\0?? 新規.txt\0");
  assert.deepEqual(await readGitStatus("/repo"), [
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
