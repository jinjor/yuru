import Type, { type Static, type TSchema } from "typebox";
import { WorktreeId } from "./arg-names.js";
import type { Result } from "./result.js";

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

// rate limit で断られた所で止まっている session。解除されるまでの間だけ存在し、
// 端末の上部にその表示と「解除されたら続きを実行する」指定を出す。
export interface RateLimitStop {
  terminalRuntimeId: TerminalRuntimeId;
  provider: SessionProvider;
  // 使い切っている枠が最後にリセットされる時刻 (epoch ms)。
  // provider がリセット時刻を返さない場合だけ null。
  resetsAt: number | null;
  continueWhenReset: boolean;
}

const AgentSessionKey = Type.String();
// pty に書き込むバイト列。JSON Schema にはバイト列の型が無いので、オブジェクトであることだけを確かめる。
const Bytes = Type.Unsafe<Uint8Array>({ type: "object" });

export interface SessionsInvokes {
  // 更新のための再起動が止めてしまう作業があるか。動いている terminal runtime から判定する。
  "sessions:hasWorking": { result: boolean };
  // 並び替え後の、その worktree の全 primary session の key。今ある session と食い違えば
  // 保存しない。
  "sessions:reorderPrimary": { result: Result<void> };
  "sessions:setContinueWhenRateLimitResets": { result: void };
  "sessions:resumePrimary": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "sessions:resumeSuggested": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "sessions:detachPrimary": { result: Result<void> };
  "sessions:create": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "sessions:openTerminal": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "sessions:killTerminalRuntime": { result: void };
  "sessions:attachPty": { result: string };
  "sessions:readyPty": { result: void };
  "sessions:detachPty": { result: void };
}

export const sessionsInvokeArgs = {
  "sessions:hasWorking": Type.Tuple([]),
  "sessions:reorderPrimary": Type.Tuple([WorktreeId, Type.Array(AgentSessionKey)]),
  "sessions:setContinueWhenRateLimitResets": Type.Tuple([
    TerminalRuntimeId,
    Type.Boolean() /* continueWhenReset */,
  ]),
  "sessions:resumePrimary": Type.Tuple([WorktreeId, AgentSessionKey]),
  "sessions:resumeSuggested": Type.Tuple([WorktreeId, AgentSessionKey]),
  "sessions:detachPrimary": Type.Tuple([WorktreeId, AgentSessionKey]),
  "sessions:create": Type.Tuple([WorktreeId, SessionProvider]),
  "sessions:openTerminal": Type.Tuple([WorktreeId]),
  "sessions:killTerminalRuntime": Type.Tuple([TerminalRuntimeId]),
  "sessions:attachPty": Type.Tuple([TerminalRuntimeId]),
  "sessions:readyPty": Type.Tuple([TerminalRuntimeId]),
  "sessions:detachPty": Type.Tuple([TerminalRuntimeId]),
} satisfies { [K in keyof SessionsInvokes]: TSchema };

export const sessionsSendArgs = {
  "sessions:writePty": Type.Tuple([TerminalRuntimeId, Bytes]),
  "sessions:resizePty": Type.Tuple([
    TerminalRuntimeId,
    Type.Number() /* cols */,
    Type.Number() /* rows */,
  ]),
};

export interface SessionsEvents {
  "sessions:terminalRuntimeExited": [terminalRuntimeId: TerminalRuntimeId];
  "sessions:ptyData": [terminalRuntimeId: TerminalRuntimeId, data: string];
}

export interface SessionsTopics {
  // rate limit で止まっている session。
  "sessions:rateLimitStops": { value: RateLimitStop[] };
  // worktree 1 件ぶんの session の表示状態 (primary session、生きている runtime)。
  "sessions:worktreeDetail": { value: WorktreeDetail };
  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
  // 走査が必要なので、一覧にも worktree の表示状態にも含めない。params は worktree と、今の
  // primary session の key を改行でつないだもの。走査はその顔ぶれが変わったときだけ行う。
  // worktree が null なら何も提案しない。
  "sessions:suggested": { value: SuggestedSessionListItem[] };
}

export const sessionsTopicParams = {
  "sessions:rateLimitStops": Type.Tuple([]),
  "sessions:worktreeDetail": Type.Tuple([WorktreeId]),
  "sessions:suggested": Type.Tuple([
    Type.Union([WorktreeId, Type.Null()]),
    Type.String() /* primarySessionKeys */,
  ]),
} satisfies { [K in keyof SessionsTopics]: TSchema };
