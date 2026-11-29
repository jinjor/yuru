import Type, { type Static } from "typebox";

export const SESSION_PROVIDER_IDS = ["claude", "codex", "kimi", "devin", "antigravity"] as const;

export const SessionProvider = Type.Enum(SESSION_PROVIDER_IDS);
export type SessionProvider = Static<typeof SessionProvider>;

export const TerminalRuntimeId = Type.String();
export type TerminalRuntimeId = Static<typeof TerminalRuntimeId>;

export type AgentActivityState = "working" | "waiting";

export interface SuggestedWorktreeSession {
  provider: SessionProvider;
  agentSessionId: string;
  // Directory the session was created in (where the agent stores it). Carried
  // so promoting the session can record where to resume it.
  cwd: string;
  timestamp: number;
}

export type WorktreeSessionState = "active" | "inactive";

type PrimarySessionState = WorktreeSessionState;

export interface PrimarySessionListItem {
  provider: SessionProvider;
  agentSessionKey: string | null;
  activeTerminalRuntimeId: string | null;
  state: PrimarySessionState;
  activityState: AgentActivityState;
  preview: string;
}

export interface SuggestedSessionListItem {
  provider: SessionProvider;
  agentSessionKey: string;
  activeTerminalRuntimeId: string | null;
  state: WorktreeSessionState;
  activityState: AgentActivityState;
  preview: string;
  timestamp: number;
}

// worktree 1 件ぶんの session の表示状態。カードと WorktreeView がそれぞれ worktreeId で
// 取得・購読する。worktree の一覧と違い、session の開始・終了や最新メッセージの更新で頻繁に変わる。
export interface WorktreeDetail {
  worktreeId: string;
  primarySessions: PrimarySessionListItem[];
  // この worktree に現在結びつく全 terminal runtime。provider session は primary link、
  // ID 未確定 runtime と standalone terminal は launch target から導出する。renderer 側で
  // 「表示中の runtime がまだ生きているか」を判定するために使う。
  activeTerminalRuntimeIds: string[];
}

export interface WorktreeSessionSelection {
  worktreeId: string;
  terminalRuntimeId: TerminalRuntimeId;
}
