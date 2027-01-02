import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Worktrees } from "./worktrees.js";

const REPO_LIST_REFRESH_INTERVAL_MS = 10_000;

export function createWorktreesChannels(
  worktrees: Worktrees,
  options: { saveEnergy: boolean },
): {
  "worktrees:repoList": ChannelSource<ChannelTypes["worktrees:repoList"]>;
  "worktrees:pullRequest": ChannelSource<ChannelTypes["worktrees:pullRequest"]>;
  "worktrees:rootPath": ChannelSource<ChannelTypes["worktrees:rootPath"]>;
} {
  return {
    "worktrees:repoList": {
      load: () => worktrees.listRepos(),
      poll: { intervalMs: REPO_LIST_REFRESH_INTERVAL_MS, whileFocused: options.saveEnergy },
    },
    "worktrees:pullRequest": { load: (worktreeId) => worktrees.getPullRequest(worktreeId) },
    "worktrees:rootPath": { load: (worktreeId) => worktrees.resolveRoot(worktreeId) },
  };
}
