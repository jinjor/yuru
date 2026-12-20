import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Worktrees } from "./worktrees.js";

// 一覧を読み直す間隔。branch の切り替えや commit は Git の外で起きるので、決まった間隔で
// 読み直して気づく。
const REPO_LIST_REFRESH_INTERVAL_MS = 10_000;

export function worktreesChannels(
  worktrees: Worktrees,
  options: { saveEnergy: boolean },
): {
  "worktrees:repoList": ChannelSource<ChannelTypes["worktrees:repoList"]>;
  "worktrees:pullRequest": ChannelSource<ChannelTypes["worktrees:pullRequest"]>;
} {
  return {
    "worktrees:repoList": {
      load: () => worktrees.listRepos(),
      poll: { intervalMs: REPO_LIST_REFRESH_INTERVAL_MS, whileFocused: options.saveEnergy },
    },
    "worktrees:pullRequest": { load: (worktreeId) => worktrees.getPullRequest(worktreeId) },
  };
}
