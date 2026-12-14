import Type from "typebox";
import { WorktreeId } from "./arg-names.js";
import { AgentId } from "./agents.js";
import type { AgentActivityState, TerminalRuntimeId } from "./terminal-runtimes.js";

export type SessionStartError = { kind: "already-starting" };

export interface SuggestedWorktreeSession {
  provider: AgentId;
  agentSessionId: string;
  // Directory the session was created in (where the agent stores it). Carried
  // so promoting the session can record where to resume it.
  cwd: string;
  timestamp: number;
}

export type WorktreeSessionState = "active" | "inactive";

type PrimarySessionState = WorktreeSessionState;

export interface PrimarySessionListItem {
  provider: AgentId;
  agentSessionKey: string | null;
  activeTerminalRuntimeId: string | null;
  state: PrimarySessionState;
  activityState: AgentActivityState;
  preview: string;
}

export interface SuggestedSessionListItem {
  provider: AgentId;
  agentSessionKey: string;
  activeTerminalRuntimeId: string | null;
  state: WorktreeSessionState;
  activityState: AgentActivityState;
  preview: string;
  timestamp: number;
}

// worktree 1 件ぶんの session の表示状態。カードと WorktreeView がそれぞれ worktreeId で
// 取得・購読する。worktree の一覧と違い、session の開始・終了や最新メッセージの更新で頻繁に変わる。
export interface WorktreeSessions {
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

const AgentSessionKey = Type.String();

export const sessionsContract = {
  invokes: {
    // 並び替え後の、その worktree の全 primary session の key。今ある session と食い違えば
    // 保存しない。
    "sessions:reorderPrimary": {
      args: Type.Tuple([WorktreeId, Type.Array(AgentSessionKey)]),
      result: Type.Unsafe<void>({}),
    },
    "sessions:resumePrimary": {
      args: Type.Tuple([WorktreeId, AgentSessionKey]),
      result: Type.Unsafe<WorktreeSessionSelection>({}),
      error: Type.Unsafe<SessionStartError>({}),
    },
    "sessions:resumeSuggested": {
      args: Type.Tuple([WorktreeId, AgentSessionKey]),
      result: Type.Unsafe<WorktreeSessionSelection>({}),
      error: Type.Unsafe<SessionStartError>({}),
    },
    "sessions:detachPrimary": {
      args: Type.Tuple([WorktreeId, AgentSessionKey]),
      result: Type.Unsafe<void>({}),
    },
    "sessions:create": {
      args: Type.Tuple([WorktreeId, AgentId]),
      result: Type.Unsafe<WorktreeSessionSelection>({}),
    },
    "sessions:openTerminal": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<WorktreeSessionSelection>({}),
    },
  },
  topics: {
    // worktree 1 件ぶんの session の表示状態 (primary session、生きている runtime)。
    "sessions:worktreeSessions": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeSessions>({}),
    },
    // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
    // 走査が必要なので、一覧にも worktree の表示状態にも含めない。worktree が null なら
    // 何も提案しない。
    "sessions:suggested": {
      params: Type.Tuple([Type.Union([WorktreeId, Type.Null()])]),
      value: Type.Unsafe<SuggestedSessionListItem[]>({}),
    },
  },
};
