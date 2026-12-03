import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import type { FetchedGitHubItem } from "../../../../src/main/features/github/github-status.ts";
import { fetchGitHubItems, gitHubTargetKey } from "../../../../src/main/features/github/api.ts";

// GitHub への問い合わせ (gh) は偽物にする。
vi.mock("../../../../src/main/features/github/api.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGitHubItems: vi.fn(),
}));

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-bookmarks-"));
process.env.YURU_HOME = path.join(testRoot, "yuru-home");

const { Bookmarks } = await import("../../../../src/main/features/bookmarks/bookmarks.ts");
const { Errors } = await import("../../../../src/main/features/errors/errors.ts");
const { addBookmarks, updateBookmarkTitle } =
  await import("../../../../src/main/features/bookmarks/store.ts");
const { toWorktreeId } = await import("../../../../src/main/worktree-identity.ts");

const worktreePath = path.join(testRoot, "worktree");
fs.mkdirSync(path.join(worktreePath, ".git"), { recursive: true });
const worktreeId = toWorktreeId("repo", worktreePath);

const { GitHubStatus } = await import("../../../../src/main/features/github/github-status.ts");
const { GitHub } = await import("../../../../src/main/features/github/github.ts");
const { Repos } = await import("../../../../src/main/features/repos/repos.ts");
const { ExternalUrl } = await import("../../../../src/main/features/external-url/external-url.ts");
const { Worktrees } = await import("../../../../src/main/features/worktrees/worktrees.ts");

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

test("GitHub の Issue / PR は、取れたタイトルを出し、まだ取れていなければ保存した値でなく URL を出す", async (t) => {
  const fetchedUrl = "https://github.com/jinjor/yuru/pull/75";
  const pendingUrl = "https://github.com/jinjor/yuru/issues/76";
  addBookmarks(worktreePath, [fetchedUrl, pendingUrl, "https://example.com/page"]);
  updateBookmarkTitle(worktreePath, pendingUrl, "Old title");
  updateBookmarkTitle(worktreePath, "https://example.com/page", "Example page");
  // GitHub に問い合わせると、番号 75 の PR だけが取れる。
  vi.mocked(fetchGitHubItems).mockImplementation(
    async (targetsByRepoSlug) =>
      new Map(
        [...targetsByRepoSlug.values()]
          .flat()
          .filter((target) => target.kind === "number" && target.number === 75)
          .map((target): [string, FetchedGitHubItem] => [gitHubTargetKey(target), pullRequest75]),
      ),
  );
  const errors = new Errors({ noticesChanged: () => {} });
  const repos = new Repos({ repoListChanged: async () => {} });
  const gitHub = new GitHub({ errors, repos });
  const gitHubStatus = new GitHubStatus({ errors });
  gitHubStatus.start();
  t.onTestFinished(() => gitHubStatus.stop());
  const worktrees = new Worktrees(
    {
      stopTerminalRuntimes: async () => {},
      worktreeRemoved: () => {},
      notifyRepoListChanged: async () => {},
      pullRequestChanged: () => {},
    },
    { repos, gitHub, gitHubStatus, errors },
  );
  const bookmarks = new Bookmarks(
    { notifyChanged: () => {}, notifyAllChanged: () => {} },
    { gitHub, gitHubStatus, errors, externalUrl: new ExternalUrl(), worktrees },
  );

  // 一覧を出すと、GitHub の対象を取りに行く。取れるまでは URL を出す。
  await bookmarks.list(worktreeId);
  await waitFor(
    () => gitHubStatus.get({ kind: "number", repoSlug: "jinjor/yuru", number: 75 }) !== undefined,
  );
  const result = await bookmarks.list(worktreeId);

  assert.ok(result.ok);
  assert.deepEqual(
    result.data.map(({ url, title }) => [url, title]),
    [
      [fetchedUrl, "Current title"],
      [pendingUrl, pendingUrl],
      ["https://example.com/page", "Example page"],
    ],
  );
});
