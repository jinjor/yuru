import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { GitHubStatusMonitor } from "../../../../src/main/services/github/status-monitor.ts";
import {
  fetchGitHubItems,
  buildGitHubTargetKey,
  type FetchedGitHubItem,
  type GitHubTarget,
} from "../../../../src/main/services/github/api.ts";
import type { GitHubItem, GitHubPullRequest } from "../../../../src/shared/github.ts";

// GitHub への問い合わせは偽物にする。本物は gh で GitHub に問い合わせる。
vi.mock("../../../../src/main/services/github/api.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGitHubItems: vi.fn(),
}));

type FetchedItems = Map<string, FetchedGitHubItem | null>;

// GitHub に問い合わせると、fetch が返す値が全部取れる。
function answerFetch(
  fetch: (targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>) => Promise<FetchedItems>,
): void {
  vi.mocked(fetchGitHubItems).mockImplementation(async (targetsByRepoSlug) => ({
    items: await fetch(targetsByRepoSlug),
    partialGitHubApiError: null,
  }));
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

const branch = (repoSlug: string, name: string): GitHubTarget => ({
  kind: "branch",
  repoSlug,
  branch: name,
});
const number = (repoSlug: string, n: number): GitHubTarget => ({
  kind: "number",
  repoSlug,
  number: n,
});

function item(status: GitHubItem, title = "Title"): FetchedGitHubItem {
  return { status, title, headRefOid: status.kind === "pr" ? "sha-head" : null };
}

function pullRequest(n: number, state: GitHubPullRequest["state"] = "open"): FetchedGitHubItem {
  return item({ kind: "pr", number: n, state, isApproved: false, url: `https://x/${n}` });
}

// 束ねられた対象に対して、キーごとの値を引いて返すだけの fetch。
function fetchFrom(itemsByKey: ReadonlyMap<string, FetchedGitHubItem>, log?: unknown[]) {
  return async (
    targetsByRepoSlug: ReadonlyMap<string, readonly GitHubTarget[]>,
  ): Promise<FetchedItems> => {
    log?.push(
      [...targetsByRepoSlug].map(([repoSlug, targets]) => [
        repoSlug,
        targets.map((target) => buildGitHubTargetKey(target)),
      ]),
    );
    return new Map(
      [...targetsByRepoSlug.values()].flat().map((target): [string, FetchedGitHubItem | null] => {
        const key = buildGitHubTargetKey(target);
        return [key, itemsByKey.get(key) ?? null];
      }),
    );
  };
}

test("同じ対象を複数の worktree が見ていても 1 度しか取りに行かない", async () => {
  const target = number("jinjor/yuru", 71);
  const fetches: unknown[] = [];
  answerFetch(fetchFrom(new Map(), fetches));
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => [target, { ...target }, branch("jinjor/yuru", "task-a")],
    onTickCompleted: () => {},
  });

  gitHubStatusMonitor.start();
  await flush();
  gitHubStatusMonitor.stop();

  assert.deepEqual(fetches, [[["jinjor/yuru", ["jinjor/yuru#71", "jinjor/yuru@task-a"]]]]);
});

test("repository を跨いだ対象を 1 回の取得に束ねる", async () => {
  const fetches: unknown[] = [];
  answerFetch(fetchFrom(new Map(), fetches));
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => [
      number("jinjor/yuru", 71),
      number("cli/cli", 900),
      // repository 名の大小は GitHub 上で区別されないので同じ束にまとまる。
      number("Jinjor/Yuru", 72),
    ],
    onTickCompleted: () => {},
  });

  gitHubStatusMonitor.start();
  await flush();
  gitHubStatusMonitor.stop();

  assert.deepEqual(fetches, [
    [
      ["jinjor/yuru", ["jinjor/yuru#71", "jinjor/yuru#72"]],
      ["cli/cli", ["cli/cli#900"]],
    ],
  ]);
});

test("値が変わった対象のキーだけを知らせる", async (t) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  const targets = [number("jinjor/yuru", 1), number("jinjor/yuru", 2)];
  const items = new Map([
    ["jinjor/yuru#1", pullRequest(1)],
    ["jinjor/yuru#2", pullRequest(2)],
  ]);
  const changes: string[][] = [];
  answerFetch(fetchFrom(items));
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => targets,
    onTickCompleted: (changedKeys) => {
      changes.push([...changedKeys].sort());
    },
  });

  gitHubStatusMonitor.start();
  await flush();
  // 初回は全件が「変わった」。
  assert.deepEqual(changes, [["jinjor/yuru#1", "jinjor/yuru#2"]]);

  // 何も変わらない tick でも呼ぶが、変わったキーは空。
  vi.advanceTimersByTime(10_000);
  await flush();
  assert.deepEqual(changes[1], []);

  items.set("jinjor/yuru#2", pullRequest(2, "merged"));
  vi.advanceTimersByTime(10_000);
  await flush();
  gitHubStatusMonitor.stop();
  assert.deepEqual(changes[2], ["jinjor/yuru#2"]);
});

test("title だけが変わった場合も知らせる", async (t) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  const target = number("jinjor/yuru", 1);
  const status: GitHubItem = { kind: "issue", number: 1, state: "open", url: "https://x/1" };
  const items = new Map([["jinjor/yuru#1", item(status, "Before")]]);
  const changes: string[][] = [];
  answerFetch(fetchFrom(items));
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => [target],
    onTickCompleted: (changedKeys) => changes.push([...changedKeys]),
  });

  gitHubStatusMonitor.start();
  await flush();
  items.set("jinjor/yuru#1", item(status, "After"));
  vi.advanceTimersByTime(10_000);
  await flush();
  gitHubStatusMonitor.stop();

  assert.deepEqual(
    changes,
    [["jinjor/yuru#1"], ["jinjor/yuru#1"]],
    "初回のあと、title の変化でもう 1 回",
  );
});

test("監視対象から外れたら覚えているのをやめる", async (t) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  const target = number("jinjor/yuru", 1);
  let watched: GitHubTarget[] = [target];
  answerFetch(fetchFrom(new Map([["jinjor/yuru#1", pullRequest(1)]])));
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => watched,
    onTickCompleted: () => {},
  });

  gitHubStatusMonitor.start();
  await flush();
  const initialEntry = gitHubStatusMonitor.get(target);
  assert.equal(initialEntry.kind === "found" ? initialEntry.item.status.number : null, 1);

  watched = [];
  vi.advanceTimersByTime(10_000);
  await flush();
  gitHubStatusMonitor.stop();

  assert.deepEqual(gitHubStatusMonitor.get(target), { kind: "pending" });
});

test("取得に失敗した対象は前回値のまま残し、失敗を知らせる", async (t) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  const target = number("jinjor/yuru", 1);
  const queryFailure = new Error("Could not query GitHub.");
  const partialFailure = new Error("Some GitHub repositories could not be read.");
  vi.mocked(fetchGitHubItems)
    .mockResolvedValueOnce({
      items: new Map([["jinjor/yuru#1", pullRequest(1)]]),
      partialGitHubApiError: null,
    })
    // クエリ全体の失敗。
    .mockRejectedValueOnce(queryFailure)
    // 一部の repository だけ解決できず、その対象が結果に入らない場合。
    .mockResolvedValueOnce({ items: new Map(), partialGitHubApiError: partialFailure });
  const changes: string[][] = [];
  const failures: unknown[] = [];
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    listTargets: async () => [target],
    onTickCompleted: (changedKeys) => changes.push([...changedKeys]),
    onTickFailed: (error) => failures.push(error),
  });

  gitHubStatusMonitor.start();
  await flush();

  vi.advanceTimersByTime(10_000);
  await flush();
  const afterFailure = gitHubStatusMonitor.get(target);
  assert.equal(afterFailure.kind === "found" ? afterFailure.item.status.number : null, 1);

  vi.advanceTimersByTime(10_000);
  await flush();
  gitHubStatusMonitor.stop();

  const afterPartial = gitHubStatusMonitor.get(target);
  assert.equal(afterPartial.kind === "found" ? afterPartial.item.status.number : null, 1);
  assert.deepEqual(changes, [["jinjor/yuru#1"], []]);
  assert.deepEqual(failures, [queryFailure, partialFailure]);
});

test("tick 中に来た refresh() は捨てずに、その tick のあとで取り直す", async () => {
  const fetches: unknown[] = [];
  let resolveFirstFetch: (items: FetchedItems) => void = () => {};
  answerFetch((targetsByRepoSlug) => {
    fetches.push(targetsByRepoSlug);
    if (fetches.length === 1) {
      return new Promise<FetchedItems>((resolve) => {
        resolveFirstFetch = resolve;
      });
    }
    return Promise.resolve(new Map());
  });
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => [number("jinjor/yuru", 1)],
    onTickCompleted: () => {},
  });

  gitHubStatusMonitor.start();
  await flush();
  assert.equal(fetches.length, 1);

  gitHubStatusMonitor.refresh();
  await flush();
  assert.equal(fetches.length, 1, "実行中の tick は中断しない");

  resolveFirstFetch(new Map());
  await flush();
  await flush();
  gitHubStatusMonitor.stop();

  assert.equal(fetches.length, 2, "終わってから取り直す");
});

test("stop() されたら実行中の tick の残りを通知しない", async () => {
  let resolveFetch: (items: FetchedItems) => void = () => {};
  answerFetch(
    () =>
      new Promise<FetchedItems>((resolve) => {
        resolveFetch = resolve;
      }),
  );
  const gitHubStatusMonitor = new GitHubStatusMonitor({
    onTickFailed: () => {},
    listTargets: async () => [number("jinjor/yuru", 1)],
    onTickCompleted: () => assert.fail("stop() 後に通知してはいけない"),
  });

  gitHubStatusMonitor.start();
  await flush();

  gitHubStatusMonitor.stop();
  resolveFetch(new Map([["jinjor/yuru#1", pullRequest(1)]]));
  await flush();
});
