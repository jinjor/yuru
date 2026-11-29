import type { SessionProvider } from "../../../../shared/sessions.js";

export type TerminalRuntimeKind = SessionProvider | "standalone";

interface TerminalRuntimeBase {
  launchWorktreePath: string;
  startedAt: number;
}

export type TerminalRuntimeInfo =
  | (TerminalRuntimeBase & { provider: null; agentSessionId: null })
  | (TerminalRuntimeBase & { provider: SessionProvider; agentSessionId: null })
  | (TerminalRuntimeBase & { provider: SessionProvider; agentSessionId: string });

export interface TerminalStartupCommand {
  command: string;
  args: readonly string[];
}

export interface TerminalLaunchRequest {
  cwd: string;
  env: Record<string, string>;
  launchLabel: string;
  runtimeKind: TerminalRuntimeKind;
  startupCommand?: TerminalStartupCommand;
  worktreePath: string;
}
