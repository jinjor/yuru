import type { IpcHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsChannel =
  | "worktreeSession:hasWorking"
  | "pty:attach"
  | "pty:ready"
  | "pty:detach"
  | "pty:write"
  | "pty:resize"
  | "rateLimitStops:setContinue"
  | "worktreeSession:resumePrimary"
  | "worktreeSession:resumeSuggested"
  | "worktreeSession:reorderPrimary"
  | "worktreeSession:detachPrimary"
  | "worktreeSession:create"
  | "worktreeTerminal:open"
  | "terminalRuntime:kill";

export function sessionsHandlers(sessions: Sessions): {
  [K in SessionsChannel]: IpcHandler<K>;
} {
  return {
    "worktreeSession:hasWorking": () => sessions.hasWorkingSession(),
    "pty:attach": (terminalRuntimeId) => sessions.attachPty(terminalRuntimeId),
    "pty:ready": (terminalRuntimeId) => sessions.readyPty(terminalRuntimeId),
    "pty:detach": (terminalRuntimeId) => sessions.detachPty(terminalRuntimeId),
    "pty:write": (terminalRuntimeId, data) => {
      sessions.ptyWrite(terminalRuntimeId, data);
    },
    "pty:resize": (terminalRuntimeId, cols, rows) => {
      sessions.ptyResize(terminalRuntimeId, cols, rows);
    },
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
