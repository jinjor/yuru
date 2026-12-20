import Type from "typebox";
import { RepoId, TopicId } from "./arg-names.js";
import { AgentId } from "./agents.js";
import type { AgentActivityState, TerminalRuntimeId } from "./terminal-runtimes.js";

export type SessionStartError = { kind: "already-starting" };

// active は runtime が動いている session。inactive は止まっていて、resume できる。
export type TopicSessionState = "active" | "inactive";

export interface TopicSessionItem {
  sessionId: string;
  provider: AgentId;
  state: TopicSessionState;
  activityState: AgentActivityState;
  // 最新のメッセージ。まだ無ければ空文字。
  preview: string;
  terminalRuntimeId: TerminalRuntimeId | null;
}

// topic 1 件ぶんの session の表示状態。並びは topic の session の並び。
export interface TopicSessions {
  topicId: string;
  sessions: TopicSessionItem[];
}

export interface StartedTerminalRuntime {
  terminalRuntimeId: TerminalRuntimeId;
}

const SessionId = Type.String();

export const sessionsContract = {
  invokes: {
    "sessions:create": {
      args: Type.Tuple([TopicId, AgentId]),
      result: Type.Unsafe<StartedTerminalRuntime>({}),
    },
    // inactive な session を resume する。active なら動いている runtime を返す。
    "sessions:resume": {
      args: Type.Tuple([TopicId, SessionId]),
      result: Type.Unsafe<StartedTerminalRuntime>({}),
      error: Type.Unsafe<SessionStartError>({}),
    },
    // inactive な session を topic から外す。agent の session 履歴は残る。
    "sessions:detach": {
      args: Type.Tuple([TopicId, SessionId]),
      result: Type.Unsafe<void>({}),
    },
    // 並び替え後の、その topic の全 session の ID。今ある session と食い違えば保存しない。
    "sessions:reorder": {
      args: Type.Tuple([TopicId, Type.Array(SessionId)]),
      result: Type.Unsafe<void>({}),
    },
    // repo のルートで素のターミナルを開く。
    "sessions:openMainTerminal": {
      args: Type.Tuple([RepoId]),
      result: Type.Unsafe<StartedTerminalRuntime>({}),
    },
  },
  channels: {
    "sessions:topicSessions": {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<TopicSessions>({}),
    },
    // repo の main で動いている素のターミナル。開いた順。
    "sessions:mainTerminals": {
      params: Type.Tuple([RepoId]),
      value: Type.Unsafe<TerminalRuntimeId[]>({}),
    },
  },
};
