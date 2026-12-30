import type { IpcHandler } from "../../../shared/ipc.js";
import type { Repos } from "./repos.js";

export function createReposHandlers(repos: Repos): {
  "repos:reorder": IpcHandler<"repos:reorder">;
} {
  return {
    "repos:reorder": (repoIds) => repos.reorderRepos(repoIds),
  };
}
