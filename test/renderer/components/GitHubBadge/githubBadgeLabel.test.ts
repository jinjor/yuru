import assert from "node:assert/strict";
import { test } from "vitest";

import { getGitHubBadgeLabel } from "../../../../src/renderer/components/GitHubBadge/githubBadgeLabel.ts";
import type { GitHubItem, GitHubPullRequest } from "../../../../src/shared/github.ts";

type GitHubIssue = Extract<GitHubItem, { kind: "issue" }>;

function pullRequest(state: GitHubPullRequest["state"], isApproved: boolean): GitHubItem {
  return {
    kind: "pr",
    number: 42,
    state,
    isApproved,
    url: "https://example.com/42",
  };
}

function issue(state: GitHubIssue["state"]): GitHubItem {
  return {
    kind: "issue",
    number: 7,
    state,
    url: "https://example.com/7",
  };
}

test("open PR は approval に応じて Approved または Open と表示する", () => {
  assert.equal(getGitHubBadgeLabel(pullRequest("open", true)), "Approved #42");
  assert.equal(getGitHubBadgeLabel(pullRequest("open", false)), "Open #42");
});

test("draft/merged/closed は approval より PR state の表示を優先する", () => {
  assert.equal(getGitHubBadgeLabel(pullRequest("draft", true)), "Draft #42");
  assert.equal(getGitHubBadgeLabel(pullRequest("merged", true)), "Merged #42");
  assert.equal(getGitHubBadgeLabel(pullRequest("closed", true)), "Closed #42");
});

test("issue は open / closed をそのまま表示する", () => {
  assert.equal(getGitHubBadgeLabel(issue("open")), "Open #7");
  assert.equal(getGitHubBadgeLabel(issue("closed")), "Closed #7");
});
