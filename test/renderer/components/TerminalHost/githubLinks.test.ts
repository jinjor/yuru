import assert from "node:assert/strict";
import { test } from "vitest";

import { findGitHubIssueOrPrLinks } from "../../../../src/renderer/components/TerminalHost/githubLinks.ts";

test("findGitHubIssueOrPrLinks は #番号を現在の GitHub repository の Issue / PR URL にする", () => {
  assert.deepEqual(findGitHubIssueOrPrLinks("Fixes #75.", "jinjor/yuru"), [
    {
      text: "#75",
      startIndex: 6,
      url: "https://github.com/jinjor/yuru/pull/75",
    },
  ]);
});

test("findGitHubIssueOrPrLinks は owner/repository#番号を外部 GitHub repository の URL にする", () => {
  assert.deepEqual(findGitHubIssueOrPrLinks("See cli/cli#1000 and #76", "jinjor/yuru"), [
    {
      text: "cli/cli#1000",
      startIndex: 4,
      url: "https://github.com/cli/cli/pull/1000",
    },
    {
      text: "#76",
      startIndex: 21,
      url: "https://github.com/jinjor/yuru/pull/76",
    },
  ]);
});

test("findGitHubIssueOrPrLinks は GitHub repository が不明なら裸の #番号をリンクにしない", () => {
  assert.deepEqual(findGitHubIssueOrPrLinks("See #75 and repo#76 and #77abc", null), []);
  assert.deepEqual(findGitHubIssueOrPrLinks("See owner/repo#75", null), [
    {
      text: "owner/repo#75",
      startIndex: 4,
      url: "https://github.com/owner/repo/pull/75",
    },
  ]);
});
