import type { TaskWorktreeMetadata } from "../primary-session-metadata.js";
import { toSessionKey } from "../session-identity.js";
import type { TerminalRuntimeInfo } from "../../terminal-runtimes/index.js";

// worktree の path は、記録の path も端末を起動した path も、Worktrees が返す正規化済みのもの。
// 文字列のまま突き合わせる。

export function indexPrimaryWorktreePathsBySessionKey(
  taskWorktrees: readonly TaskWorktreeMetadata[],
): Map<string, string> {
  const worktreePathsBySessionKey = new Map<string, string>();
  for (const taskWorktree of taskWorktrees) {
    for (const primarySession of taskWorktree.primarySessions) {
      worktreePathsBySessionKey.set(
        toSessionKey(primarySession.provider, primarySession.agentSessionId),
        taskWorktree.worktreePath,
      );
    }
  }
  return worktreePathsBySessionKey;
}

export function resolveTerminalRuntimeTaskWorktreePath(
  runtime: TerminalRuntimeInfo,
  primaryWorktreePathsBySessionKey: ReadonlyMap<string, string>,
): string | null {
  // session ID を持たない runtime (shell と、ID 未確定の agent) は、起動した worktree に出す。
  if (runtime.agentSessionId === null) {
    return runtime.launchWorktreePath;
  }
  return (
    primaryWorktreePathsBySessionKey.get(toSessionKey(runtime.provider, runtime.agentSessionId)) ??
    null
  );
}

export function indexTerminalRuntimeIdsByTaskWorktreePath(
  terminalRuntimes: ReadonlyMap<string, TerminalRuntimeInfo>,
  primaryWorktreePathsBySessionKey: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const runtimeIdsByWorktreePath = new Map<string, string[]>();
  for (const [terminalRuntimeId, runtime] of terminalRuntimes) {
    const worktreePath = resolveTerminalRuntimeTaskWorktreePath(
      runtime,
      primaryWorktreePathsBySessionKey,
    );
    if (!worktreePath) {
      continue;
    }
    const runtimeIds = runtimeIdsByWorktreePath.get(worktreePath);
    if (runtimeIds) {
      runtimeIds.push(terminalRuntimeId);
    } else {
      runtimeIdsByWorktreePath.set(worktreePath, [terminalRuntimeId]);
    }
  }
  return runtimeIdsByWorktreePath;
}
