import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, test, vi } from "vitest";

import {
  fetchGitHubItems,
  findPullRequestsContainingCommit,
  getGitHubRepoSlug,
  gitHubTargetKey,
  parseGitHubItemUrl,
  toBranchPullRequest,
} from "../../../../src/main/features/github/api.ts";
import type { GitHubItem, GitHubPullRequest } from "../../../../src/shared/github.ts";
import type {
  FetchedGitHubItem,
  GitHubTarget,
} from "../../../../src/main/features/github/github-status.ts";
import { Errors } from "../../../../src/main/features/errors/errors.ts";
import { execAllowingFailure } from "../../../../src/main/infra/exec.ts";
import { saveMetadata } from "../../../../src/main/repos/metadata.ts";
import { toWorktreeId } from "../../../../src/main/worktree-identity.ts";

// gh は GitHub に問い合わせるので偽物にする。gh があってログインしていることにし、
// gh api graphql の応答はテストごとに決める。ほかのコマンド (git) は本物を動かす。
vi.mock("../../../../src/main/infra/exec.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/exec.ts")>();
  return {
    ...original,
    exec: vi.fn((command: string, args: string[], cwd: string) =>
      command === "gh" ? Promise.resolve("") : original.exec(command, args, cwd),
    ),
    execAllowingFailure: vi.fn(),
  };
});

const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-github-api-")));
const previousYuruHome = process.env.YURU_HOME;
process.env.YURU_HOME = path.join(tempDir, "yuru-home");

afterAll(() => {
  if (previousYuruHome === undefined) {
    delete process.env.YURU_HOME;
  } else {
    process.env.YURU_HOME = previousYuruHome;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

let errors: Errors;

beforeEach(() => {
  vi.mocked(execAllowingFailure).mockReset();
  errors = new Errors({ noticesChanged: () => {} });
});

// gh api graphql が response を返す。gh は GraphQL の errors があると失敗で終わるので、
// そのときは exitError も返す。
function respondToGraphql(response: unknown, exitError: Error | null = null) {
  vi.mocked(execAllowingFailure).mockResolvedValue({
    stdout: typeof response === "string" ? response : JSON.stringify(response),
    error: exitError,
  });
}

// 最後に gh api graphql へ渡したクエリ。
function sentQuery(): string {
  return sentArgument("query") ?? "";
}

let repoCount = 0;

// origin が remoteUrl の git リポジトリ。
function createRepo(remoteUrl: string): string {
  repoCount += 1;
  const repoPath = path.join(tempDir, `repo-${repoCount}`);
  fs.mkdirSync(repoPath);
  execFileSync("git", ["init", "-q"], { cwd: repoPath });
  execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: repoPath });
  return repoPath;
}

// Yuru に登録した、origin が remoteUrl の repo の worktreeId。
function registerRepo(remoteUrl: string): string {
  const repoPath = createRepo(remoteUrl);
  saveMetadata({ repos: [{ id: "repo-1", repoPath }], taskWorktrees: [] });
  return toWorktreeId("repo-1", repoPath);
}

const branchTarget = (branch: string): GitHubTarget => ({
  kind: "branch",
  repoSlug: "jinjor/yuru",
  branch,
});
const numberTarget = (number: number): GitHubTarget => ({
  kind: "number",
  repoSlug: "jinjor/yuru",
  number,
});

// 取れた結果。1 件も取れなかった (null) なら、テストを落とす。
async function fetchOrFail(
  targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
): Promise<ReadonlyMap<string, FetchedGitHubItem | null>> {
  const result = await fetchGitHubItems(targetsByRepoSlug, errors);
  assert.ok(result);
  return result;
}

// target について取れたものの status。取れていなければ、テストを落とす。
function statusOf(
  result: ReadonlyMap<string, FetchedGitHubItem | null>,
  target: GitHubTarget,
): GitHubItem {
  const item = result.get(gitHubTargetKey(target));
  assert.ok(item);
  return item.status;
}

function pullRequestNode(overrides: Record<string, unknown> = {}) {
  return {
    __typename: "PullRequest",
    number: 1,
    state: "OPEN",
    isDraft: false,
    reviewDecision: null,
    title: "Add a thing",
    url: "https://example.com/1",
    headRefOid: "sha-1",
    ...overrides,
  };
}

test("getGitHubRepoSlug は GitHub の origin URL から owner/repository を取り出す", async () => {
  for (const remoteUrl of [
    "git@github.com:jinjor/yuru.git",
    "https://github.com/jinjor/yuru.git",
    "ssh://git@github.com/jinjor/yuru.git",
  ]) {
    assert.equal(await getGitHubRepoSlug(createRepo(remoteUrl)), "jinjor/yuru", remoteUrl);
  }
  assert.equal(await getGitHubRepoSlug(createRepo("https://gitlab.com/jinjor/yuru.git")), null);
});

test("parseGitHubItemUrl は issue / pull のどちらの URL も同じ番号の対象にする", () => {
  assert.deepEqual(parseGitHubItemUrl("https://github.com/jinjor/yuru/issues/71"), {
    kind: "number",
    repoSlug: "jinjor/yuru",
    number: 71,
  });
  assert.deepEqual(parseGitHubItemUrl("https://github.com/jinjor/yuru/pull/71/"), {
    kind: "number",
    repoSlug: "jinjor/yuru",
    number: 71,
  });
  assert.deepEqual(parseGitHubItemUrl("https://github.com/jinjor/yuru/issues/71?x=1#y"), {
    kind: "number",
    repoSlug: "jinjor/yuru",
    number: 71,
  });
});

test("parseGitHubItemUrl は issue / pull 以外や GitHub 以外の URL を弾く", () => {
  assert.equal(parseGitHubItemUrl("https://github.com/jinjor/yuru"), null);
  assert.equal(parseGitHubItemUrl("https://github.com/jinjor/yuru/discussions/3"), null);
  assert.equal(parseGitHubItemUrl("https://github.com/jinjor/yuru/blob/main/README.md"), null);
  assert.equal(parseGitHubItemUrl("https://github.com/jinjor/yuru/pull/72/files?diff=split"), null);
  assert.equal(parseGitHubItemUrl("https://example.com/jinjor/yuru/issues/71"), null);
  assert.equal(parseGitHubItemUrl("https://github.com/jinjor/yuru/issues/abc"), null);
  assert.equal(parseGitHubItemUrl("not a url"), null);
});

test("gitHubTargetKey は repository 名の大小を無視して同じ対象を同じキーにする", () => {
  assert.equal(
    gitHubTargetKey({ kind: "number", repoSlug: "Jinjor/Yuru", number: 7 }),
    gitHubTargetKey(numberTarget(7)),
  );
  assert.notEqual(gitHubTargetKey(numberTarget(7)), gitHubTargetKey(branchTarget("7")));
});

test("fetchGitHubItems は branch と番号のエイリアスを 1 クエリに束ねる", async () => {
  respondToGraphql({ data: {} });
  await fetchGitHubItems(
    new Map([["jinjor/yuru", [branchTarget("feature-a"), numberTarget(71)]]]),
    errors,
  );
  const query = sentQuery();
  assert.match(query, /r0: repository\(owner: "jinjor", name: "yuru"\)/);
  assert.match(query, /t0: pullRequests\(headRefName: "feature-a", first: 1/);
  assert.match(query, /orderBy: \{field: CREATED_AT, direction: DESC\}/);
  assert.match(query, /t1: issueOrPullRequest\(number: 71\)/);
  assert.match(query, /\.\.\. on Issue \{ __typename number state title url \}/);
});

test("fetchGitHubItems は repository を跨いでも 1 クエリに束ねる", async () => {
  respondToGraphql({ data: {} });
  await fetchGitHubItems(
    new Map([
      ["jinjor/yuru", [numberTarget(71)]],
      ["cli/cli", [{ kind: "number", repoSlug: "cli/cli", number: 900 }]],
    ]),
    errors,
  );
  const query = sentQuery();
  assert.match(query, /^query \{ r0: repository\(owner: "jinjor", name: "yuru"\) /);
  assert.match(query, /r1: repository\(owner: "cli", name: "cli"\) \{ t0: issueOrPullRequest/);
});

test("fetchGitHubItems は branch 名の引用符をエスケープする", async () => {
  respondToGraphql({ data: {} });
  await fetchGitHubItems(new Map([["jinjor/yuru", [branchTarget('a"b')]]]), errors);
  const query = sentQuery();
  assert.match(query, /headRefName: "a\\"b"/);
});

test("fetchGitHubItems は state と isDraft を PR の状態へ写す", async () => {
  const targets = [
    branchTarget("a"),
    branchTarget("b"),
    branchTarget("c"),
    branchTarget("d"),
    branchTarget("e"),
  ];
  respondToGraphql({
    data: {
      r0: {
        t0: { nodes: [pullRequestNode({ reviewDecision: "APPROVED" })] },
        t1: { nodes: [pullRequestNode({ number: 2, isDraft: true, headRefOid: "sha-2" })] },
        t2: {
          nodes: [
            pullRequestNode({
              number: 3,
              state: "MERGED",
              reviewDecision: "APPROVED",
              headRefOid: "sha-3",
            }),
          ],
        },
        t3: {
          nodes: [
            pullRequestNode({
              number: 4,
              state: "CLOSED",
              reviewDecision: "CHANGES_REQUESTED",
              headRefOid: "sha-4",
            }),
          ],
        },
        t4: { nodes: [] },
      },
    },
  });
  const result = await fetchOrFail(new Map([["jinjor/yuru", targets]]));
  assert.deepEqual(result.get(gitHubTargetKey(targets[0])), {
    status: {
      kind: "pr",
      number: 1,
      state: "open",
      isApproved: true,
      url: "https://example.com/1",
    },
    title: "Add a thing",
    headRefOid: "sha-1",
  });
  assert.equal(statusOf(result, targets[1]).state, "draft");
  assert.equal(statusOf(result, targets[2]).state, "merged");
  assert.equal(statusOf(result, targets[3]).state, "closed");
  const closed = statusOf(result, targets[3]);
  assert.ok(closed.kind === "pr");
  assert.equal(closed.isApproved, false);
  assert.equal(result.get(gitHubTargetKey(targets[4])), null);
});

test("fetchGitHubItems は種別を __typename で決める", async () => {
  const targets = [numberTarget(71), numberTarget(72)];
  respondToGraphql({
    data: {
      r0: {
        t0: {
          __typename: "Issue",
          number: 71,
          state: "CLOSED",
          title: "Something broke",
          url: "https://github.com/jinjor/yuru/issues/71",
        },
        t1: pullRequestNode({ number: 72, url: "https://github.com/jinjor/yuru/pull/72" }),
      },
    },
  });
  const result = await fetchOrFail(new Map([["jinjor/yuru", targets]]));
  assert.deepEqual(result.get(gitHubTargetKey(targets[0])), {
    status: {
      kind: "issue",
      number: 71,
      state: "closed",
      url: "https://github.com/jinjor/yuru/issues/71",
    },
    title: "Something broke",
    headRefOid: null,
  });
  assert.equal(statusOf(result, targets[1]).kind, "pr");
});

test("fetchGitHubItems は解決できなかった repository の分だけを結果から落とす", async () => {
  const yuruTargets = [numberTarget(71)];
  const cliTarget: GitHubTarget = { kind: "number", repoSlug: "cli/cli", number: 900 };
  // gh は errors があると非ゼロで終わるが、解決できた repository の分は data に入っている。
  respondToGraphql({
    data: {
      r0: { t0: pullRequestNode({ number: 71 }) },
      r1: null,
    },
    errors: [{ type: "NOT_FOUND", path: ["r1"] }],
  });
  const result = await fetchOrFail(
    new Map([
      ["jinjor/yuru", yuruTargets],
      ["cli/cli", [cliTarget]],
    ]),
  );
  assert.equal(statusOf(result, yuruTargets[0]).number, 71);
  assert.equal(result.has(gitHubTargetKey(cliTarget)), false, "取れなかった分は前回値を使う");
});

test("fetchGitHubItems は想定外の形なら null を返す", async () => {
  const targetsByRepoSlug = new Map([["jinjor/yuru", [branchTarget("a")]]]);
  for (const response of ["not json", {}, { data: null }]) {
    respondToGraphql(response);
    assert.equal(await fetchGitHubItems(targetsByRepoSlug, errors), null, JSON.stringify(response));
  }
});

test("fetchGitHubItems は必須フィールドが欠けた node を対象なし扱いにする", async () => {
  const targets = [branchTarget("a"), numberTarget(71)];
  respondToGraphql({
    data: {
      r0: {
        t0: { nodes: [{ __typename: "PullRequest", number: 1, state: "OPEN", title: "x" }] },
        t1: { __typename: "Issue", number: 71, state: "PLANNED", title: "x", url: "u" },
      },
    },
  });
  const result = await fetchOrFail(new Map([["jinjor/yuru", targets]]));
  assert.equal(result.get(gitHubTargetKey(targets[0])), null);
  assert.equal(result.get(gitHubTargetKey(targets[1])), null);
});

function fetchedPullRequest(
  state: GitHubPullRequest["state"],
  headRefOid: string,
): FetchedGitHubItem {
  return {
    status: { kind: "pr", number: 1, state, isApproved: false, url: "https://example.com/1" },
    title: "Add a thing",
    headRefOid,
  };
}

test("toBranchPullRequest は open/draft を head の一致に関わらずその branch の PR とみなす", () => {
  const fetched = fetchedPullRequest("open", "sha-x");
  assert.deepEqual(toBranchPullRequest(fetched, "sha-y"), fetched.status);
});

test("toBranchPullRequest は merged/closed を head が一致するときだけその branch の PR とみなす", () => {
  const merged = fetchedPullRequest("merged", "sha-a");
  assert.deepEqual(toBranchPullRequest(merged, "sha-a"), merged.status);
  assert.equal(toBranchPullRequest(merged, "sha-b"), null);
  assert.equal(toBranchPullRequest(fetchedPullRequest("closed", "sha-a"), "sha-b"), null);
});

test("toBranchPullRequest は PR なしと issue を null にする", () => {
  assert.equal(toBranchPullRequest(null, "sha-a"), null);
  assert.equal(
    toBranchPullRequest(
      {
        status: { kind: "issue", number: 71, state: "open", url: "https://example.com/71" },
        title: "Something broke",
        headRefOid: null,
      },
      "sha-a",
    ),
    null,
  );
});

// 最後に gh api graphql へ -f で渡した変数。
function sentArgument(name: string): string | undefined {
  const call = vi.mocked(execAllowingFailure).mock.calls.at(-1);
  assert.ok(call);
  return call[1].find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

function pullRequestsContainingCommitResponse(object: unknown): string {
  return JSON.stringify({ data: { repository: { object } } });
}

test("findPullRequestsContainingCommit は commit に紐づく PR を全部返す", async () => {
  respondToGraphql(
    pullRequestsContainingCommitResponse({
      associatedPullRequests: {
        nodes: [
          pullRequestNode({ number: 1, state: "MERGED", bodyText: "Body of 1" }),
          pullRequestNode({ number: 2, url: "https://example.com/2", bodyText: "" }),
        ],
      },
    }),
  );

  const result = await findPullRequestsContainingCommit(
    registerRepo("git@github.com:jinjor/yuru.git"),
    "sha-1",
    errors,
  );

  assert.deepEqual(sentArgument("oid"), "sha-1");
  assert.deepEqual(sentArgument("owner"), "jinjor");
  assert.deepEqual(sentArgument("name"), "yuru");
  assert.deepEqual(result, {
    ok: true,
    data: [
      {
        status: {
          kind: "pr",
          number: 1,
          state: "merged",
          isApproved: false,
          url: "https://example.com/1",
        },
        title: "Add a thing",
        bodyText: "Body of 1",
      },
      {
        status: {
          kind: "pr",
          number: 2,
          state: "open",
          isApproved: false,
          url: "https://example.com/2",
        },
        title: "Add a thing",
        bodyText: "",
      },
    ],
  });
});

test("findPullRequestsContainingCommit は GitHub に無い commit を空配列にする", async () => {
  respondToGraphql(pullRequestsContainingCommitResponse(null));

  const result = await findPullRequestsContainingCommit(
    registerRepo("git@github.com:jinjor/yuru.git"),
    "sha-1",
    errors,
  );

  assert.deepEqual(result, { ok: true, data: [] });
});

test("findPullRequestsContainingCommit は想定外の形なら null を返す", async () => {
  const worktreeId = registerRepo("git@github.com:jinjor/yuru.git");
  for (const response of [
    "",
    JSON.stringify({ errors: [] }),
    pullRequestsContainingCommitResponse({}),
  ]) {
    respondToGraphql(response);
    assert.deepEqual(
      await findPullRequestsContainingCommit(worktreeId, "sha-1", errors),
      { ok: true, data: null },
      response,
    );
  }
});

test("findPullRequestsContainingCommit は GitHub に無い repo なら問い合わせずに null を返す", async () => {
  const result = await findPullRequestsContainingCommit(
    registerRepo("https://gitlab.com/jinjor/yuru.git"),
    "sha-1",
    errors,
  );

  assert.deepEqual(result, { ok: true, data: null });
  assert.equal(vi.mocked(execAllowingFailure).mock.calls.length, 0);
});
