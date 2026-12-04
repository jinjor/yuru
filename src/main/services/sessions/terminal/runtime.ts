import type { AgentActivityState, SessionProvider } from "../../../../shared/sessions.js";
import type { PtyTerminal } from "../../../infra/terminal/pty-terminal.js";

export type TerminalRuntimeKind = SessionProvider | "standalone";

interface TerminalRuntimeBase {
  launchWorktreePath: string;
  startedAt: number;
}

export type TerminalRuntimeInfo =
  | (TerminalRuntimeBase & { provider: null; agentSessionId: null })
  | (TerminalRuntimeBase & { provider: SessionProvider; agentSessionId: null })
  | (TerminalRuntimeBase & { provider: SessionProvider; agentSessionId: string });

// 動いている端末 1 つ分。端末本体と、それで何が動いているか。session ID が分かった時は info を
// 丸ごと差し替える。
export interface TerminalRuntime {
  ptyTerminal: PtyTerminal;
  info: TerminalRuntimeInfo;
  // 端末が最後に出力した時刻。Yuru の入力への反応として描き直した分は含めない。
  lastOutputAt: number | null;
  // Yuru が最後に入力・リサイズした時刻。
  lastInputAt: number | null;
  // session の監視が前回 renderer へ送った値。agent が動いていない端末では使わない。
  monitor: SessionMonitorState;
  // renderer の表示との接続。表示が開いていない間は null。
  attachment: PtyAttachment | null;
}

// 表示がスナップショットを描き終える（ready）までに届いた出力は pendingChunks に溜め、
// ready の時にまとめて送る。
interface PtyAttachment {
  ready: boolean;
  pendingChunks: string[];
}

// 監視は、前回 renderer へ送った値と比べて、変わった時だけ送り直す。
export interface SessionMonitorState {
  activityState: AgentActivityState;
  preview: string | null;
  checkingPreview: boolean;
}

export function createTerminalRuntime(
  ptyTerminal: PtyTerminal,
  info: TerminalRuntimeInfo,
): TerminalRuntime {
  return {
    ptyTerminal,
    info,
    lastOutputAt: null,
    lastInputAt: null,
    monitor: { activityState: "waiting", preview: null, checkingPreview: false },
    attachment: null,
  };
}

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

// 起動したが、まだ terminal runtime として登録していない端末。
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

// 起動したが、まだ agent の session ID が決まっていない agent の端末。
export interface PendingProviderTerminal extends PendingTerminal {
  provider: SessionProvider;
  agentSessionId: string | null;
  existingAgentSessionIds: ReadonlySet<string>;
  initialInput: string | null;
  initialPrompt: string | null;
}
