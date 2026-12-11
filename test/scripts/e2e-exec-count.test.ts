import assert from "node:assert/strict";
import { test } from "vitest";
import {
  formatExecCountReport,
  normalizeExecCommand,
  summarizeExecLog,
} from "../e2e/exec-count.ts";

test("normalizeExecCommand は git / gh のサブコマンドとバイナリ名に丸める", () => {
  assert.equal(normalizeExecCommand("git", ["-C", "/repo", "status", "--porcelain"]), "git status");
  assert.equal(
    normalizeExecCommand("/usr/bin/git", [
      "-c",
      "core.quotepath=false",
      "worktree",
      "list",
      "--porcelain",
    ]),
    "git worktree list",
  );
  assert.equal(
    normalizeExecCommand("git", ["--no-pager", "worktree", "add", "/tmp/wt", "feat"]),
    "git worktree add",
  );
  assert.equal(normalizeExecCommand("gh", ["api", "graphql"]), "gh api");
  assert.equal(normalizeExecCommand("/opt/homebrew/bin/rg", ["--json", "foo"]), "rg");
  assert.equal(normalizeExecCommand("lsof", ["-n"]), "lsof");
});

test("summarizeExecLog は複数ログを合算して件数降順で返す", () => {
  const logA = [
    JSON.stringify({ cmd: "git", args: ["-C", "/a", "status"] }),
    JSON.stringify({ cmd: "git", args: ["worktree", "list"] }),
  ].join("\n");
  const logB = [
    JSON.stringify({ cmd: "git", args: ["status", "-z"] }),
    JSON.stringify({ cmd: "/bin/rg", args: ["--files"] }),
  ].join("\n");

  const summary = summarizeExecLog([logA, logB]);
  assert.deepEqual(summary, {
    total: 4,
    commands: {
      "git status": 2,
      "git worktree list": 1,
      rg: 1,
    },
  });
});

test("formatExecCountReport はベースラインとの差分を表示する", () => {
  const report = formatExecCountReport(
    { total: 5, commands: { "git status": 3, rg: 2 } },
    { total: 4, commands: { "git status": 3, "git diff": 1 } },
    { heading: "E2E exec counts:" },
  );
  assert.match(report, /total: 4 -> 5 \(\+1\)/);
  assert.match(report, /git status: 3 -> 3$/m);
  assert.match(report, /rg: 0 -> 2 \(\+2\)/);
  assert.match(report, /git diff: 1 -> 0 \(-1\)/);
});
