import Type, { type Static } from "typebox";
import { WorktreeId } from "./arg-names.js";
import type { Result } from "./result.js";

export const SESSION_PROVIDER_IDS = ["claude", "codex", "kimi", "devin", "antigravity"] as const;

export const SessionProvider = Type.Enum(SESSION_PROVIDER_IDS);
export type SessionProvider = Static<typeof SessionProvider>;

// provider の表示名。main と renderer の両方が使う固定の値。
export const SESSION_PROVIDER_LABELS: Record<SessionProvider, string> = {
  claude: "Claude",
  codex: "Codex",
  kimi: "Kimi",
  devin: "Devin",
  antigravity: "Antigravity",
};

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

export const sessionsContract = {
  invokes: {
    // 更新のための再起動が止めてしまう作業があるか。動いている terminal runtime から判定する。
    "sessions:hasWorking": {
      args: Type.Tuple([]),
      result: Type.Unsafe<boolean>({}),
    },
    // 並び替え後の、その worktree の全 primary session の key。今ある session と食い違えば
    // 保存しない。
    "sessions:reorderPrimary": {
      args: Type.Tuple([WorktreeId, Type.Array(AgentSessionKey)]),
      result: Type.Unsafe<Result<void>>({}),
    },
    "sessions:setContinueWhenRateLimitResets": {
      args: Type.Tuple([TerminalRuntimeId, Type.Boolean() /* continueWhenReset */]),
      result: Type.Unsafe<void>({}),
    },
    "sessions:resumePrimary": {
      args: Type.Tuple([WorktreeId, AgentSessionKey]),
      result: Type.Unsafe<Result<WorktreeSessionSelection, { message: string; detail?: string }>>(
        {},
      ),
    },
    "sessions:resumeSuggested": {
      args: Type.Tuple([WorktreeId, AgentSessionKey]),
      result: Type.Unsafe<Result<WorktreeSessionSelection, { message: string; detail?: string }>>(
        {},
      ),
    },
    "sessions:detachPrimary": {
      args: Type.Tuple([WorktreeId, AgentSessionKey]),
      result: Type.Unsafe<Result<void>>({}),
    },
    "sessions:create": {
      args: Type.Tuple([WorktreeId, SessionProvider]),
      result: Type.Unsafe<Result<WorktreeSessionSelection, { message: string; detail?: string }>>(
        {},
      ),
    },
    "sessions:openTerminal": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<Result<WorktreeSessionSelection, { message: string; detail?: string }>>(
        {},
      ),
    },
    "sessions:killTerminalRuntime": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
    "sessions:attachPty": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<string>({}),
    },
    "sessions:readyPty": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
    "sessions:detachPty": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
  },
  sends: {
    "sessions:writePty": {
      args: Type.Tuple([TerminalRuntimeId, Bytes]),
    },
    "sessions:resizePty": {
      args: Type.Tuple([TerminalRuntimeId, Type.Number() /* cols */, Type.Number() /* rows */]),
    },
  },
  topics: {
    // rate limit で止まっている session。
    "sessions:rateLimitStops": {
      params: Type.Tuple([]),
      value: Type.Unsafe<RateLimitStop[]>({}),
    },
    // worktree 1 件ぶんの session の表示状態 (primary session、生きている runtime)。
    "sessions:worktreeDetail": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeDetail>({}),
    },
    // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
    // 走査が必要なので、一覧にも worktree の表示状態にも含めない。params は worktree と、今の
    // primary session の key を改行でつないだもの。走査はその顔ぶれが変わったときだけ行う。
    // worktree が null なら何も提案しない。
    "sessions:suggested": {
      params: Type.Tuple([
        Type.Union([WorktreeId, Type.Null()]),
        Type.String() /* primarySessionKeys */,
      ]),
      value: Type.Unsafe<SuggestedSessionListItem[]>({}),
    },
  },
};

// main から renderer への通知。検査しないので型だけを書く。
export interface SessionsEvents {
  "sessions:terminalRuntimeExited": [terminalRuntimeId: TerminalRuntimeId];
  "sessions:ptyData": [terminalRuntimeId: TerminalRuntimeId, data: string];
}
