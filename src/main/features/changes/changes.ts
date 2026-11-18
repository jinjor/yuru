import type { GitPathState } from "../../../shared/changes.js";
import type { Result } from "../../../shared/ipc.js";
import { toAppError } from "../../errors/app-error.js";
import { recordAppWarning } from "../../errors/center.js";
import { ok } from "../../errors/result.js";
import { getHeadSha as loadHeadSha } from "../../infra/git/repo.js";
import { getGitPathStates as loadGitPathStates } from "../../infra/git/status.js";
import { resolveWorktreeRoot } from "../worktrees/index.js";

export async function getPathStates(worktreeId: string): Promise<Result<GitPathState[]>> {
  const worktreePath = await resolveWorktreeRoot(worktreeId);
  if (!worktreePath) {
    return ok([]);
  }
  try {
    return ok(await loadGitPathStates(worktreePath));
  } catch (error) {
    // 3 秒ポーリングで呼ばれるため、失敗は警告として記録しつつ Changes は空表示にする。
    recordAppWarning(toAppError(error, { command: "git" }));
    return ok([]);
  }
}

export async function getHeadSha(worktreeId: string): Promise<Result<string | null>> {
  const worktreePath = await resolveWorktreeRoot(worktreeId);
  if (!worktreePath) {
    return ok(null);
  }
  return ok(await loadHeadSha(worktreePath));
}
