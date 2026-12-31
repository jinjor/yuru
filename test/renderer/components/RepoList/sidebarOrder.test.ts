import assert from "node:assert/strict";
import { test } from "vitest";
import type { TopicListItem } from "../../../../src/shared/topics.ts";
import { sortTopicsByIds } from "../../../../src/renderer/components/RepoList/sidebarOrder.ts";

function topic(topicId: string, repoId: string): TopicListItem {
  return { topicId, repoId, name: topicId, selectedWorktreeId: null };
}

test("sortTopicsByIds は対象 repo の topic だけを並べ替え、並びに無い topic は後ろに残す", () => {
  const topics = [topic("a1", "a"), topic("b1", "b"), topic("a2", "a"), topic("a3", "a")];

  assert.deepEqual(
    sortTopicsByIds(topics, "a", ["a2", "a1"]).map((entry) => entry.topicId),
    ["b1", "a2", "a1", "a3"],
  );
});
