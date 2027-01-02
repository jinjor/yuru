import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import {
  fetchGitHubItems,
  buildGitHubTargetKey,
  type FetchedGitHubItem,
} from "../../../../src/main/services/github/api.ts";

// GitHub への問い合わせ (gh) は偽物にする。
vi.mock("../../../../src/main/services/github/api.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGitHubItems: vi.fn(),
}));

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-bookmarks-"));
process.env.YURU_HOME = path.join(testRoot, "yuru-home");
process.env.YURU_METADATA_PATH = path.join(testRoot, "metadata.json");

const repoPath = path.join(testRoot, "repo");
fs.mkdirSync(repoPath, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoPath });
fs.writeFileSync(
  process.env.YURU_METADATA_PATH,
  JSON.stringify({ repos: [{ id: "repo", repoPath }] }),
);

const { Bookmarks } = await import("../../../../src/main/services/bookmarks/bookmarks.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { Filesystem } = await import("../../../../src/main/services/filesystem/filesystem.ts");
const { WorktreeFiles } =
  await import("../../../../src/main/services/worktree-files/worktree-files.ts");
const { addBookmarks, loadBookmarks, updateBookmarkTitle } =
  await import("../../../../src/main/services/bookmarks/store.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { ExternalUrl } = await import("../../../../src/main/services/external-url/external-url.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { Topics } = await import("../../../../src/main/services/topics/topics.ts");

const pullRequest75: FetchedGitHubItem = {
  status: {
    kind: "pr",
    number: 75,
    state: "open",
    isApproved: false,
    url: "https://github.com/jinjor/yuru/pull/75",
  },
  title: "Current title",
  headRefOid: "sha",
};

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !condition(); attempt++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(condition());
}

function createServices() {
  const errors = new Errors({ onNoticesChanged: () => {} });
  const repos = new Repos({ onRepoListChanged: async () => {} });
  const gitHub = new GitHub({ errors });
  const worktrees = new Worktrees(
    { onRepoListChanged: async () => {}, onPullRequestChanged: () => {} },
    { repos, gitHub, errors },
  );
  const filesystem = new Filesystem({ errors });
  const worktreeFiles = new WorktreeFiles({ worktrees, filesystem });
  const topics = new Topics(
    { onTopicsChanged: async () => {} },
    { repos, worktrees, worktreeFiles, errors },
  );
  const bookmarks = new Bookmarks(
    { onBookmarksChanged: () => {}, onAllBookmarksChanged: () => {} },
    { gitHub, errors, externalUrl: new ExternalUrl(), topics },
  );
  return { gitHub, topics, bookmarks };
}

async function createTopic(topics: InstanceType<typeof Topics>): Promise<string> {
  const result = await topics.createTopic("repo", "Topic");
  assert.ok(result.ok);
  return result.data.topicId;
}

test("GitHub の Issue / PR は、取れたタイトルを出し、まだ取れていなければ保存した値でなく URL を出す", async (t) => {
  const { gitHub, topics, bookmarks } = createServices();
  const topicId = await createTopic(topics);
  const fetchedUrl = "https://github.com/jinjor/yuru/pull/75";
  const pendingUrl = "https://github.com/jinjor/yuru/issues/76";
  addBookmarks(
    topicId,
    [fetchedUrl, pendingUrl, "https://example.com/page"].map((url) => ({ url, title: url })),
  );
  updateBookmarkTitle(topicId, pendingUrl, "Old title");
  updateBookmarkTitle(topicId, "https://example.com/page", "Example page");
  // GitHub に問い合わせると、番号 75 の PR だけが取れる。
  vi.mocked(fetchGitHubItems).mockImplementation(async (targetsByRepoSlug) => ({
    items: new Map(
      [...targetsByRepoSlug.values()]
        .flat()
        .filter((target) => target.kind === "number" && target.number === 75)
        .map((target): [string, FetchedGitHubItem] => [buildGitHubTargetKey(target), pullRequest75]),
    ),
    partialGitHubApiError: null,
  }));
  const gitHubStatus = gitHub.getGitHubStatus();
  gitHubStatus.start();
  t.onTestFinished(() => gitHubStatus.stop());

  // 一覧を出すと、GitHub の対象を取りに行く。取れるまでは URL を出す。
  bookmarks.listTopicBookmarks(topicId);
  await bookmarks.addBookmark(topicId, "https://example.com/other");
  await waitFor(
    () =>
      gitHubStatus.get({ kind: "number", repoSlug: "jinjor/yuru", number: 75 }).kind !== "pending",
  );
  const listed = bookmarks.listTopicBookmarks(topicId);

  assert.deepEqual(
    listed.slice(0, 3).map(({ url, title }) => [url, title]),
    [
      [fetchedUrl, "Current title"],
      [pendingUrl, pendingUrl],
      ["https://example.com/page", "Example page"],
    ],
  );
});

test("絶対パスと ~/ で始まるパスは file のブックマークとしてファイル名を title にする", async () => {
  const { topics, bookmarks } = createServices();
  const topicId = await createTopic(topics);

  assert.deepEqual(await bookmarks.addBookmark(topicId, "/tmp/../tmp/e2e-ci-notes.md"), {
    ok: true,
    data: undefined,
  });
  assert.deepEqual(await bookmarks.addBookmark(topicId, "~/.claude/settings.json"), {
    ok: true,
    data: undefined,
  });
  assert.deepEqual(loadBookmarks(topicId), [
    { url: "/tmp/e2e-ci-notes.md", title: "e2e-ci-notes.md", kind: "file" },
    {
      url: path.join(os.homedir(), ".claude", "settings.json"),
      title: "settings.json",
      kind: "file",
    },
  ]);
});

test("名前の無いルートディレクトリは、パスを title にする", async () => {
  const { topics, bookmarks } = createServices();
  const topicId = await createTopic(topics);

  await bookmarks.addBookmark(topicId, "/");
  assert.deepEqual(loadBookmarks(topicId), [{ url: "/", title: "/", kind: "file" }]);
});

test("開けない URL や無くなった topic には登録しない", async () => {
  const { topics, bookmarks } = createServices();
  const topicId = await createTopic(topics);

  assert.deepEqual(await bookmarks.addBookmark(topicId, "javascript:alert(1)"), {
    ok: false,
    error: { kind: "invalid-url", url: "javascript:alert(1)" },
  });
  assert.deepEqual(await bookmarks.addBookmark("missing-topic", "https://example.com"), {
    ok: false,
    error: { kind: "topic-unavailable" },
  });
});

test("topic を閉じると、その topic のブックマークだけを消す", async () => {
  const { topics, bookmarks } = createServices();
  const closingTopicId = await createTopic(topics);
  const keptTopicId = await createTopic(topics);
  addBookmarks(closingTopicId, [{ url: "https://example.com/a", title: "a" }]);
  addBookmarks(keptTopicId, [{ url: "https://example.com/b", title: "b" }]);

  await topics.closeTopic(closingTopicId);

  assert.deepEqual(bookmarks.listTopicBookmarks(closingTopicId), []);
  assert.deepEqual(
    bookmarks.listTopicBookmarks(keptTopicId).map(({ url }) => url),
    ["https://example.com/b"],
  );
});
