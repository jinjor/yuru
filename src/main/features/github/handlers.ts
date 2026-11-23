import type { CommandHandler } from "../../../shared/ipc.js";
import { findPullRequestsContainingCommit } from "./api.js";

export const githubHandlers: {
  "github:findPullRequestsContainingCommit": CommandHandler<"github:findPullRequestsContainingCommit">;
} = {
  "github:findPullRequestsContainingCommit": (worktreeId, oid) =>
    findPullRequestsContainingCommit(worktreeId, oid),
};
