import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Worktrees } from "./worktrees.js";

export function worktreesTopics(worktrees: Worktrees): {
  repos: TopicSource<TopicTypes["repos"]>;
  "worktrees:pullRequest": TopicSource<TopicTypes["worktrees:pullRequest"]>;
} {
  return {
    repos: { load: () => worktrees.listRepos() },
    "worktrees:pullRequest": { load: (worktreeId) => worktrees.getPullRequest(worktreeId) },
  };
}
