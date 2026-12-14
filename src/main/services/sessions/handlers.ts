import type { IpcHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsChannel =
  | "sessions:resumePrimary"
  | "sessions:resumeSuggested"
  | "sessions:reorderPrimary"
  | "sessions:detachPrimary"
  | "sessions:create"
  | "sessions:openTerminal";

export function sessionsHandlers(sessions: Sessions): {
  [K in SessionsChannel]: IpcHandler<K>;
} {
  return {
    "sessions:resumePrimary": (worktreeId, agentSessionKey) =>
      sessions.resumePrimarySession(worktreeId, agentSessionKey),
    "sessions:resumeSuggested": (worktreeId, agentSessionKey) =>
      sessions.resumeSuggestedSession(worktreeId, agentSessionKey),
    "sessions:reorderPrimary": (worktreeId, agentSessionKeys) =>
      sessions.reorderPrimarySessions(worktreeId, agentSessionKeys),
    "sessions:detachPrimary": (worktreeId, agentSessionKey) =>
      sessions.detachPrimarySession(worktreeId, agentSessionKey),
    "sessions:create": (worktreeId, provider) =>
      sessions.createSessionForWorktree(worktreeId, provider),
    "sessions:openTerminal": (worktreeId) => sessions.openWorktreeTerminal(worktreeId),
  };
}
