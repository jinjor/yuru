import type * as pty from "node-pty";
import type { TerminalScreen } from "./screen.js";

export interface PendingTerminal {
  proc: pty.IPty;
  command: string;
  launchCwd: string;
  launchLabel: string;
  terminalScreen: TerminalScreen;
  startupOutput: string;
  worktreePath: string;
  terminalRuntimeId: string;
  startedAt: number;
  exited: boolean;
  exitCode?: number;
  signal?: number;
  startupSettled: boolean;
  startupFailureReported: boolean;
}
