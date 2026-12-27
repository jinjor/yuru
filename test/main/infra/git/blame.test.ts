import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi, type TestContext } from "vitest";

import { getGitBlame, getGitCommitMessage } from "../../../../src/main/infra/git/blame.ts";
import { exec } from "../../../../src/main/infra/exec.ts";
import { readCurrentDiffContent } from "../../../../src/main/services/changes/diff-source.ts";
import type { GitDiffScope } from "../../../../src/shared/changes.ts";
import type { GitBlame } from "../../../../src/shared/preview.ts";

async function blameForScope(
  cwd: string,
  filePath: string,
  scope: GitDiffScope | undefined,
): Promise<GitBlame | null> {
  const content = await readCurrentDiffContent(cwd, filePath, scope ?? null);
  if (content === null) {
    return null;
  }
  return getGitBlame(cwd, filePath, content);
}

// git は本物を動かす。本物の git が出さない形の出力を確かめるときだけ、blame の出力を差し替える。
vi.mock("../../../../src/main/infra/exec.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/exec.ts")>();
  return { ...original, exec: vi.fn(original.exec) };
});

// このテストの間だけ、git blame が output を返す。
async function answerBlame(t: TestContext, output: string): Promise<void> {
  const { exec: realExec } = await vi.importActual<
    typeof import("../../../../src/main/infra/exec.ts")
  >("../../../../src/main/infra/exec.ts");
  vi.mocked(exec).mockImplementation((command, args, cwd, input) =>
    command === "git" && args[0] === "blame"
      ? Promise.resolve(output)
      : realExec(command, args, cwd, input),
  );
  t.onTestFinished(() => {
    vi.mocked(exec).mockImplementation(realExec);
  });
}

function cleanGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.GIT_DIR;
  delete next.GIT_WORK_TREE;
  return next;
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, env: cleanGitEnv(process.env), encoding: "utf8" }).trim();
}

function makeTempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-blame-"));
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeRepo(t: TestContext): string {
  const dir = makeTempDir(t);
  git(["init"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
  return dir;
}

function commitAll(dir: string, message: string, date?: string): string {
  git(["add", "."], dir);
  git(
    ["-c", "commit.gpgsign=false", "commit", "-m", message, ...(date ? ["--date", date] : [])],
    dir,
  );
  return git(["rev-parse", "HEAD"], dir);
}

// 行ごとの commit の summary。未コミットは null。
function summaries(blame: GitBlame | null): (string | null)[] {
  assert.ok(blame);
  return blame.commitIndexByLine.map((index) =>
    index === null ? null : blame.commits[index].summary,
  );
}

const OID_A = "a".repeat(40);

test("getGitBlame は行ごとに commit を割り当て、commit の作者・時刻・要約を返す", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "line 1\nline 2\n");
  const first = commitAll(dir, "first", "@1700000000 +0900");
  fs.writeFileSync(path.join(dir, "a.txt"), "line 1\nline 2\nline 4\n");
  const second = commitAll(dir, "second", "@1700000100 +0900");
  fs.writeFileSync(path.join(dir, "a.txt"), "line 1\nline 2\nline 3\nline 4\n");

  const blame = await blameForScope(dir, "a.txt", undefined);
  assert.ok(blame);

  // 2 行目の first は、1 行目で出た commit なので git は情報行を省く。それでも同じ commit を指す。
  assert.deepEqual(blame.commitIndexByLine, [0, 0, null, 1]);
  assert.deepEqual(blame.commits, [
    {
      oid: first,
      author: "Test",
      authorTimeMs: 1700000000 * 1000,
      summary: "first",
      historyTruncated: false,
    },
    {
      oid: second,
      author: "Test",
      authorTimeMs: 1700000100 * 1000,
      summary: "second",
      historyTruncated: false,
    },
  ]);
});

test("getGitBlame は git blame の想定外の header と、行の順に来ない出力を拒否する", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "line 1\nline 2\n");
  commitAll(dir, "first");

  await answerBlame(t, "not a header\n");
  await assert.rejects(blameForScope(dir, "a.txt", undefined), /Unexpected blame/);

  await answerBlame(t, [`${OID_A} 2 2 1`, "author-time 1700000000", "\tline 2", ""].join("\n"));
  await assert.rejects(blameForScope(dir, "a.txt", undefined), /expected line 1, got 2/);
});

test("getGitBlame は作業ツリーの未コミットの行を null にする", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  commitAll(dir, "first");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
  commitAll(dir, "second");
  fs.writeFileSync(path.join(dir, "a.txt"), "zero\none\ntwo\nthree\n");

  const blame = await blameForScope(dir, "a.txt", undefined);
  assert.ok(blame);

  assert.deepEqual(summaries(blame), [null, "first", "first", "second"]);
  assert.equal(blame.commits[0].author, "Test");
});

test("getGitBlame は staged では stage 済みの内容を blame し、unstaged の行を含めない", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  commitAll(dir, "first");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\nstaged\n");
  git(["add", "a.txt"], dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\nstaged\nunstaged\n");

  assert.deepEqual(summaries(await blameForScope(dir, "a.txt", "staged")), ["first", null]);
  assert.deepEqual(summaries(await blameForScope(dir, "a.txt", "unstaged")), ["first", null, null]);
});

test("getGitBlame は committed では HEAD の内容を blame する", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  commitAll(dir, "first");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  commitAll(dir, "second");
  fs.writeFileSync(path.join(dir, "a.txt"), "uncommitted\n");

  assert.deepEqual(summaries(await blameForScope(dir, "a.txt", "committed")), ["first", "second"]);
});

test("getGitBlame は stage 済みの rename を元の path の履歴まで遡る", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "old.txt"), "1\n2\n3\n4\n5\n");
  commitAll(dir, "first");
  git(["mv", "old.txt", "new.txt"], dir);

  assert.deepEqual(summaries(await blameForScope(dir, "new.txt", undefined)), [
    "first",
    "first",
    "first",
    "first",
    "first",
  ]);
});

test("getGitBlame は untracked のファイルとコミットの無い repo で全行を未コミットにする", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo");

  assert.deepEqual(await blameForScope(dir, "a.txt", undefined), {
    commitIndexByLine: [null, null],
    commits: [],
  });

  fs.writeFileSync(path.join(dir, "tracked.txt"), "tracked\n");
  commitAll(dir, "first");
  fs.writeFileSync(path.join(dir, "untracked.txt"), "one\n");
  assert.deepEqual(await blameForScope(dir, "untracked.txt", undefined), {
    commitIndexByLine: [null],
    commits: [],
  });
});

test("getGitBlame は表示側にファイルが無ければ null を返す", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  commitAll(dir, "first");
  fs.rmSync(path.join(dir, "a.txt"));

  assert.equal(await blameForScope(dir, "a.txt", undefined), null);
});

test("getGitBlame は shallow clone の境界 commit を履歴切れとして印を付ける", async (t) => {
  const origin = makeRepo(t);
  fs.writeFileSync(path.join(origin, "a.txt"), "one\n");
  commitAll(origin, "first");
  fs.writeFileSync(path.join(origin, "a.txt"), "one\ntwo\n");
  commitAll(origin, "second");
  fs.writeFileSync(path.join(origin, "a.txt"), "one\ntwo\nthree\n");
  commitAll(origin, "third");

  const clone = path.join(makeTempDir(t), "clone");
  git(["clone", "--depth", "2", `file://${origin}`, clone], origin);

  const blame = await blameForScope(clone, "a.txt", undefined);
  assert.ok(blame);

  // 境界の second より古い one も second のものとして出るが、履歴切れの印で見分けられる。
  assert.deepEqual(summaries(blame), ["second", "second", "third"]);
  assert.deepEqual(
    blame.commits.map((commit) => [commit.summary, commit.historyTruncated]),
    [
      ["second", true],
      ["third", false],
    ],
  );
});

test("getGitCommitMessage はメッセージ全文を返し、OID でない値は git に渡さない", async (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  const oid = commitAll(dir, "Summary line\n\nBody line");

  assert.equal(await getGitCommitMessage(dir, oid), "Summary line\n\nBody line");
  await assert.rejects(() => getGitCommitMessage(dir, "--output=/tmp/x"), /Invalid commit id/);
});
