import type { TopicSource } from "../../../shared/ipc.js";
import type { Worktrees } from "./worktrees.js";

export function worktreesTopics(worktrees: Worktrees): { repos: TopicSource<"repos"> } {
  return {
    repos: { load: () => worktrees.listRepos() },
  };
}
