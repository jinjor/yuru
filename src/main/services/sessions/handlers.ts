import type { IpcHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsChannel =
  | "sessions:hasWorking"
  | "sessions:attachPty"
  | "sessions:readyPty"
  | "sessions:detachPty"
  | "sessions:writePty"
  | "sessions:resizePty"
  | "sessions:setContinueWhenRateLimitResets"
  | "sessions:resumePrimary"
  | "sessions:resumeSuggested"
  | "sessions:reorderPrimary"
  | "sessions:detachPrimary"
  | "sessions:create"
  | "sessions:openTerminal"
  | "sessions:killTerminalRuntime";

export function sessionsHandlers(sessions: Sessions): {
  [K in SessionsChannel]: IpcHandler<K>;
} {
  return {
    "sessions:hasWorking": () => sessions.hasWorkingSession(),
    "sessions:attachPty": (terminalRuntimeId) => sessions.attachPty(terminalRuntimeId),
    "sessions:readyPty": (terminalRuntimeId) => sessions.readyPty(terminalRuntimeId),
    "sessions:detachPty": (terminalRuntimeId) => sessions.detachPty(terminalRuntimeId),
    "sessions:writePty": (terminalRuntimeId, data) => {
      sessions.ptyWrite(terminalRuntimeId, data);
    },
    "sessions:resizePty": (terminalRuntimeId, cols, rows) => {
      sessions.ptyResize(terminalRuntimeId, cols, rows);
    },
    "sessions:setContinueWhenRateLimitResets": (terminalRuntimeId, continueWhenReset) =>
      sessions.setContinueWhenRateLimitResets(terminalRuntimeId, continueWhenReset),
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
    "sessions:killTerminalRuntime": (terminalRuntimeId) =>
      sessions.killTerminalRuntime(terminalRuntimeId),
  };
}
