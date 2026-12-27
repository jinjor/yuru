import Type from "typebox";
import { RepoId, TopicId } from "./arg-names.js";
import { AgentId } from "./agents.js";
import type { AgentActivityState, TerminalRuntimeId } from "./terminal-runtimes.js";

export type SessionStartError = { kind: "already-starting" };

export type TopicSessionState = "active" | "inactive";

export interface TopicSessionItem {
  sessionId: string;
  provider: AgentId;
  state: TopicSessionState;
  activityState: AgentActivityState;
  preview: string;
  terminalRuntimeId: TerminalRuntimeId | null;
}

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
    "sessions:resume": {
      args: Type.Tuple([TopicId, SessionId]),
      result: Type.Unsafe<StartedTerminalRuntime>({}),
      error: Type.Unsafe<SessionStartError>({}),
    },
    "sessions:detach": {
      args: Type.Tuple([TopicId, SessionId]),
      result: Type.Unsafe<void>({}),
    },
    "sessions:reorder": {
      args: Type.Tuple([TopicId, Type.Array(SessionId)]),
      result: Type.Unsafe<void>({}),
    },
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
    "sessions:mainTerminals": {
      params: Type.Tuple([RepoId]),
      value: Type.Unsafe<TerminalRuntimeId[]>({}),
    },
  },
};
