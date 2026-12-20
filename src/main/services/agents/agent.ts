import type { ResolvedCommand } from "../../infra/command-paths.js";
import type { WorktreeSessionHint } from "./session-detection.js";
import type { AgentId } from "../../../shared/agents.js";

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

// session ID を待つ間に agent が見る、端末の面。
export interface AgentTerminal {
  hasExited(): boolean;
}

// 端末で起動した agent の CLI。
export interface StartedAgent {
  terminal: AgentTerminal;
  // 端末で起動したプロセスの ID。
  pid: number;
  startedAt: number;
}

// 端末で agent の CLI を起動する仕方。
export interface Launch {
  cwd: string;
  args: string[];
}

// topic で新しい session を始める起動。session ID は、起動した CLI が作るまで分からない。
export interface SessionLaunch extends Launch {
  // 起動した CLI を受け取り、この起動で作られた session の ID が分かるまで待つ。分かる前に
  // CLI が終わったら例外。
  waitForSessionId(started: StartedAgent): Promise<string>;
}

// session を始める topic。agent には context として渡す。
export interface SessionContext {
  // Yuru が session に付けた ID。agent が作った session を見分ける印として context に入れる。
  sessionId: string;
  // session を起動する repo のルート。
  repoPath: string;
  topicName: string;
  worktrees: readonly { label: string; worktreePath: string; branch: string | null }[];
  // yuru CLI で worktree を指定して始めた session の作業場所。指定がなければ null。
  focusWorktreePath: string | null;
  initialPrompt?: string;
  model?: string;
}

interface ResumeSessionTarget {
  provider: AgentId;
  agentSessionId: string;
  // Directory to launch the resume in (where the agent stored the session).
  cwd: string;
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
  // 変える (Claude の CLAUDE.md 探索など) が、利用状況はアカウント
  // 全体の話で worktree とは無関係なので、どの worktree にも紐づかない一時ディレクトリで起動する。
  loadPlanUsage(command: ResolvedCommand): Promise<PlanUsage>;
  // Agent Skills の標準の置き場所を読まない agent が、Yuru の skill を自分の方法で受け取れるように
  // する。標準の置き場所を読む agent は持たない (Agents がそこに置く)。
  installYuruSkill?(sourceSkillPath: string): Promise<void>;
  createResumeLaunch(session: ResumeSessionTarget): Promise<Launch>;
  createSessionLaunch(context: SessionContext): Promise<SessionLaunch>;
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
}
