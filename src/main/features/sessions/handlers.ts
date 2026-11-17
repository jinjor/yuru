import type { CommandHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsCommand =
  | "worktree:detail"
  | "worktreeSession:listSuggested"
  | "worktreeSession:hasWorking"
  | "pty:attach"
  | "pty:ready"
  | "pty:detach"
  | "rateLimitStops:setContinue"
  | "worktreeSession:resumePrimary"
  | "worktreeSession:resumeSuggested"
  | "worktreeSession:reorderPrimary"
  | "worktreeSession:detachPrimary"
  | "worktreeSession:create"
  | "worktreeTerminal:open"
  | "terminalRuntime:kill";

export function sessionsHandlers(sessions: Sessions): {
  [K in SessionsCommand]: CommandHandler<K>;
} {
  return {
    "worktree:detail": (worktreeId) => sessions.getWorktreeDetail(worktreeId),
    "worktreeSession:listSuggested": (worktreeId) => sessions.getSuggestedSessions(worktreeId),
    "worktreeSession:hasWorking": () => sessions.hasWorkingSession(),
    "pty:attach": (terminalRuntimeId) => sessions.attachPty(terminalRuntimeId),
    "pty:ready": (terminalRuntimeId) => sessions.readyPty(terminalRuntimeId),
    "pty:detach": (terminalRuntimeId) => sessions.detachPty(terminalRuntimeId),
    "rateLimitStops:setContinue": (terminalRuntimeId, continueWhenReset) =>
      sessions.setContinueWhenRateLimitResets(terminalRuntimeId, continueWhenReset),
    "worktreeSession:resumePrimary": (worktreeId, agentSessionKey) =>
      sessions.resumePrimarySession(worktreeId, agentSessionKey),
    "worktreeSession:resumeSuggested": (worktreeId, agentSessionKey) =>
      sessions.resumeSuggestedSession(worktreeId, agentSessionKey),
    "worktreeSession:reorderPrimary": (worktreeId, agentSessionKeys) =>
      sessions.reorderPrimarySessions(worktreeId, agentSessionKeys),
    "worktreeSession:detachPrimary": (worktreeId, agentSessionKey) =>
      sessions.detachPrimarySession(worktreeId, agentSessionKey),
    "worktreeSession:create": (worktreeId, provider) =>
      sessions.createSessionForWorktree(worktreeId, provider),
    "worktreeTerminal:open": (worktreeId) => sessions.openWorktreeTerminal(worktreeId),
    "terminalRuntime:kill": (terminalRuntimeId) => sessions.killTerminalRuntime(terminalRuntimeId),
  };
}
