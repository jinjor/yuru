import type { ResolvedAgentCommand } from "./command.js";
import type { WorktreeSessionHint } from "./session-detection.js";

// Yuru が扱える agent の CLI。
export type AgentId = "claude" | "codex" | "kimi" | "devin" | "antigravity";

// 端末の様子から見た、agent が作業中か、入力を待っているか。
export type AgentActivityState = "working" | "waiting";

// プランのリミット 1 枠ぶんの使用状況。session が消費したトークン量ではなく、agent の
// サービス自身が「この枠を何 % 使ったか」として返してくる値。
export interface PlanUsageWindow {
  usedPercent: number;
  // 枠がリセットされる時刻 (epoch ms)。返さないときだけ null。
  resetsAt: number | null;
}

export interface SessionSnapshot {
  provider: AgentId;
  agentSessionId: string;
  project: string;
  lastMessage: string;
  timestamp: number;
}

export interface SessionPreview {
  lastMessage: string;
  timestamp: number;
}

// 起動直後の初期化で agent が使う、端末の面。
export interface AgentTerminal {
  hasExited(): boolean;
  serializeScreen(): Promise<string>;
  // 入力を送信する。verify を渡すと、それが true を返すまで待ち、受け取られたかを返す。
  submitInput(input: string, options?: { verify?: () => Promise<boolean> }): Promise<boolean>;
}

// 起動した agent の CLI。agent はこれを使って、自分の session ID を見つける。
export interface PendingSession {
  terminal: AgentTerminal;
  // 端末で起動したプロセスの ID。
  pid: number;
  launchCwd: string;
  worktreePath: string;
  startedAt: number;
  existingAgentSessionIds: ReadonlySet<string>;
  initialInput: string | null;
}

export interface LaunchRequest {
  cwd: string;
  args: string[];
  worktreePath: string;
  existingAgentSessionIds?: ReadonlySet<string>;
  // Startup context delivered by the provider during waitForSessionId.
  initialInput?: string;
  // Requested task typed by the runtime after provider initialization.
  initialPrompt?: string;
}

export interface WorktreeContext {
  repoPath: string;
  worktreePath: string;
  worktreeName: string;
  branchName: string;
  initialPrompt?: string;
  model?: string;
}

interface ResumeSessionTarget {
  provider: AgentId;
  agentSessionId: string;
  // Directory to launch the resume in (where the agent stored the session).
  cwd: string;
  project: string;
}

// provider が返したプランの利用状況。取得そのものに失敗した場合は例外になるので、
// ここに現れる「取れなかった」状態は unavailable だけ (呼び出し側は例外を failed
// として扱う)。unavailable はエラーではなく、その provider に読むべきデータが
// そもそも無いことを表す。
export type PlanUsage =
  | {
      state: "ok";
      // その provider がその枠を持たないときは null。
      fiveHour: PlanUsageWindow | null;
      weekly: PlanUsageWindow | null;
    }
  | { state: "logged-out" }
  | { state: "no-plan-limits" }
  | { state: "unavailable" };

export interface Agent {
  id: AgentId;
  command: string;
  // Yuru をこの agent の session の中から起動したときに、Yuru が受け継ぐ親の session の印に
  // なる環境変数。文字列は変数名そのもの、正規表現は名前のパターン。Yuru が開く端末はどれも
  // 新しい top-level の場所なので、端末を開くたびにこれを消す。
  parentSessionEnvNames(): readonly (string | RegExp)[];
  loadStoredSessions(): Promise<SessionSnapshot[]>;
  loadStoredSessionPreview(agentSessionId: string): Promise<SessionPreview | null>;
  loadWorktreeSessionHints(worktreePaths: readonly string[]): Promise<WorktreeSessionHint[]>;
  hasStoredSession(agentSessionId: string): Promise<boolean>;
  // command はログインシェルで解決した CLI の絶対パスと PATH。Yuru は認証情報を
  // 自分では扱わず、CLI に自分のログインを使わせる。agent の CLI は cwd を見て挙動を
  // 変える (Claude の CLAUDE.md 探索、kimi の workspace 判定) が、利用状況はアカウント
  // 全体の話で worktree とは無関係なので、どの worktree にも紐づかない一時ディレクトリで起動する。
  loadPlanUsage(command: ResolvedAgentCommand): Promise<PlanUsage>;
  createResumeLaunch(session: ResumeSessionTarget): Promise<LaunchRequest>;
  createWorktreeLaunch(context: WorktreeContext): Promise<LaunchRequest>;
  // Complete provider-specific initialization, including initialInput delivery,
  // and return the session ID. The runtime owns registration and monitoring.
  waitForSessionId(pending: PendingSession): Promise<string>;
  // Prefer explicit titles or visible input prompts over output, which can
  // include idle animations. Read the screen only when the provider needs it.
  // null means the provider does not expose a recognized state.
  detectActivityState?(
    terminalTitle: string,
    readVisibleText: () => string,
  ): AgentActivityState | null;
  // Whether the session is stopped where the provider refused a request for
  // rate limiting. Reads the agent's own record of the refusal; agents that do
  // not record one leave this out and never auto-continue.
  isStoppedByRateLimit?(agentSessionId: string): Promise<boolean>;
  // Whether the agent recorded a terminal-submitted message into its session
  // store. The runtime uses this to verify delivery of initialPrompt.
  hasRecordedInitialInput?(agentSessionId: string, initialInput: string): Promise<boolean>;
}
