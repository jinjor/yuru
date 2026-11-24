import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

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

// 番号 75 の PR だけを取れたことにする GitHub。
const gitHubStatus = {
  subscribe: () => ({ setTargets: () => {}, dispose: () => {} }),
  get: (target) =>
    target.kind === "number" && target.number === 75
      ? {
          status: {
            kind: "pr",
            number: 75,
            state: "open",
            isApproved: false,
            url: "https://github.com/jinjor/yuru/pull/75",
          },
          title: "Current title",
          headRefOid: "sha",
        }
      : undefined,
};

test("GitHub の Issue / PR は、取れたタイトルを出し、まだ取れていなければ保存した値でなく URL を出す", async () => {
  const fetchedUrl = "https://github.com/jinjor/yuru/pull/75";
  const pendingUrl = "https://github.com/jinjor/yuru/issues/76";
  addBookmarks(worktreePath, [fetchedUrl, pendingUrl, "https://example.com/page"]);
  updateBookmarkTitle(worktreePath, pendingUrl, "Old title");
  updateBookmarkTitle(worktreePath, "https://example.com/page", "Example page");
  const bookmarks = new Bookmarks(
    { notifyChanged: () => {}, notifyAllChanged: () => {} },
    { gitHubStatus, errors: new Errors({ noticesChanged: () => {} }) },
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
