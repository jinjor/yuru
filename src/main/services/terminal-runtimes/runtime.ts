import type { AgentActivityState } from "../../../shared/terminal-runtimes.js";
import type { AgentId } from "../../../shared/agents.js";
import type { PtyTerminal } from "../../infra/terminal/pty-terminal.js";
import type { AgentTerminal } from "../agents/index.js";

export type TerminalRuntimeKind = AgentId | "standalone";

type TerminalRuntimeOwner =
  | { kind: "session"; topicId: string; sessionId: string }
  | { kind: "terminal"; topicId: string; number: number };

interface TerminalRuntimeBase {
  owner: TerminalRuntimeOwner;
  startedAt: number;
}

export type TerminalRuntimeInfo =
  | (TerminalRuntimeBase & { provider: null; agentSessionId: null })
  | (TerminalRuntimeBase & { provider: AgentId; agentSessionId: null })
  | (TerminalRuntimeBase & { provider: AgentId; agentSessionId: string });

export interface TerminalRuntime {
  ptyTerminal: PtyTerminal;
  info: TerminalRuntimeInfo;
  lastOutputAt: number | null;
  lastInputAt: number | null;
  monitor: SessionMonitorState;
  attachment: PtyAttachment | null;
  localSize: PtySize;
  sizeOverridden: boolean;
}

export interface PtySize {
  cols: number;
  rows: number;
}

interface PtyAttachment {
  ready: boolean;
  pendingChunks: string[];
}

export interface SessionMonitorState {
  activityState: AgentActivityState;
  preview: string | null;
  checkingPreview: boolean;
}

export function createTerminalRuntime(
  ptyTerminal: PtyTerminal,
  info: TerminalRuntimeInfo,
  localSize: PtySize,
): TerminalRuntime {
  return {
    ptyTerminal,
    info,
    lastOutputAt: null,
    lastInputAt: null,
    monitor: { activityState: "waiting", preview: null, checkingPreview: false },
    attachment: null,
    localSize,
    sizeOverridden: false,
  };
}

export interface TerminalStartupCommand {
  command: string;
  args: readonly string[];
  launchLabel: string;
}

export interface TerminalLaunchRequest {
  cwd: string;
  env: Record<string, string>;
  startupCommand?: TerminalStartupCommand;
  info: TerminalRuntimeInfo;
}

export interface StartedTerminal {
  terminalRuntimeId: string;
  terminal: AgentTerminal;
  pid: number;
}
