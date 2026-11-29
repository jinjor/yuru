import type { PtyTerminal } from "./pty-terminal.js";

export interface PendingTerminal {
  ptyTerminal: PtyTerminal;
  command: string;
  launchCwd: string;
  launchLabel: string;
  startupOutput: string;
  worktreePath: string;
  terminalRuntimeId: string;
  startedAt: number;
  startupSettled: boolean;
  startupFailureReported: boolean;
}
