import { setTimeout } from "node:timers/promises";
import type { AgentActivityState } from "../agent.js";
import type { Launch, StartedAgent, SessionPreview, Agent, SessionSnapshot } from "../agent.js";
import { normalizeRealPath } from "../real-path.js";
import { loadSessionContextPrompt, USER_REQUEST_PREFIX } from "../session-context-prompt.js";
import { loadDevinPlanUsage } from "./plan-usage.js";
import {
  hasSessionRow,
  listSessionIds,
  readLastAssistantMessage,
  readSessionRow,
  readSessionRows,
  readUserMessageContents,
  withDevinStore,
} from "./store.js";

const SESSION_POLL_INTERVAL_MS = 500;
// sessions.created_at の粒度が 1 秒のため、同じ秒に作られた session を取りこぼさないよう
// 起動時刻に余裕を持たせる。
const SESSION_STARTED_MARGIN_MS = 2_000;

function detectActivityState(
  _terminalTitle: string,
  readVisibleText: () => string,
): AgentActivityState | null {
  // Devin はアイドルプロンプトでもピッカー内でも再描画を続ける。タイトルは活動状態ではなく
  // session 名を示す。画面に残った過去の入力プロンプトで誤判定しないよう、最新のプロンプトと
  // フッターだけを読む。
  const lines = readVisibleText().trimEnd().split("\n");
  const footer = lines.at(-1)?.trim() ?? "";
  if (/^↑↓ select(?: · [^·]+)* · ↵ confirm(?: · [^·]+)* · esc cancel$/.test(footer)) {
    return "waiting";
  }
  if (
    /(?:^|\n)↑↓ navigate · ↵ select · \? help me out · esc cancel(?:\n\? Not ready to answer, help me out!)?$/.test(
      lines.slice(-2).join("\n"),
    )
  ) {
    return "waiting";
  }
  const prompt = lines.reverse().find((line) => /^[❭❯>] /.test(line));
  return prompt !== undefined &&
    /^[❭❯>] Ask Devin to build features, fix bugs, or work on your code$/.test(prompt)
    ? "waiting"
    : null;
}

// devin は worktree コンテキストと、USER_REQUEST_PREFIX 以降のユーザー指示をまとめた
// 全体を最初のユーザーメッセージとして受け取る。
function buildFirstUserMessage(contextPrompt: string, initialPrompt: string | undefined): string {
  return initialPrompt === undefined
    ? contextPrompt
    : `${contextPrompt}\n\n${USER_REQUEST_PREFIX}${initialPrompt}`;
}

async function loadStoredSessions(): Promise<SessionSnapshot[]> {
  return withDevinStore(
    (db) =>
      readSessionRows(db).map((row) => {
        const preview = readLastAssistantMessage(db, row.agentSessionId);
        return {
          provider: "devin" as const,
          agentSessionId: row.agentSessionId,
          project: row.workDir,
          lastMessage: preview?.text ?? row.title,
          timestamp: Math.max(row.lastActivityAt, preview?.timestamp ?? 0),
        };
      }),
    [],
  );
}

async function loadStoredSessionPreview(agentSessionId: string): Promise<SessionPreview | null> {
  return withDevinStore((db) => {
    const message = readLastAssistantMessage(db, agentSessionId);
    if (message) {
      return { lastMessage: message.text, timestamp: message.timestamp };
    }
    const row = readSessionRow(db, agentSessionId);
    return row ? { lastMessage: row.title, timestamp: row.lastActivityAt } : null;
  }, null);
}

async function hasStoredSession(agentSessionId: string): Promise<boolean> {
  return withDevinStore((db) => hasSessionRow(db, agentSessionId), false);
}

// 起動した session は、作業ディレクトリ配下に新しく作られ、注入したコンテキストが記録されたもの。
// コンテキストに Yuru session ID を含むため、すべて repo ルートで devin を動かしていても
// 並行起動同士が互いの session を誤認しない。trust 確認やログイン画面で session 作成前に
// 止まることがあるため独自のタイムアウトは設けず、プロセス終了でのみ待ちを打ち切る。
async function waitForSessionId(
  launch: Launch,
  sessionMarker: string,
  existingSessionIds: ReadonlySet<string>,
  started: StartedAgent,
): Promise<string> {
  const launchWorkDir = normalizeRealPath(launch.cwd);
  for (;;) {
    const found = withDevinStore((db) => {
      const candidates = readSessionRows(db).filter(
        (row) =>
          !existingSessionIds.has(row.agentSessionId) &&
          // スキーマ変更などで created_at を読めなかった行は 0 になるが、それだけでは除外しない。
          // 起動時点の ID スナップショットと記録済みコンテキストで新規 session を判別できる。
          (row.createdAt === 0 || row.createdAt >= started.startedAt - SESSION_STARTED_MARGIN_MS) &&
          normalizeRealPath(row.workDir) === launchWorkDir,
      );
      const contentsBySession = readUserMessageContents(
        db,
        candidates.map((candidate) => candidate.agentSessionId),
      );
      return (
        candidates.find((candidate) =>
          (contentsBySession.get(candidate.agentSessionId) ?? []).some((content) =>
            content.includes(sessionMarker),
          ),
        )?.agentSessionId ?? null
      );
    }, null);
    if (found !== null) {
      return found;
    }
    if (started.terminal.hasExited()) {
      throw new Error("Devin exited before creating a session");
    }
    await setTimeout(SESSION_POLL_INTERVAL_MS);
  }
}

export const agent: Agent = {
  id: "devin",
  command: "devin",
  // devin session の端末の中から Yuru 自身を実行すると、親の権限モードやサンドボックス設定が
  // 子プロセスに漏れてしまう（例: 確認なしですべて承認する devin）。CHISEL_SESSION_DB は
  // session 検出のため子プロセスが書くストアと Yuru が読むストアを一致させるべく残す。
  parentSessionEnvNames: () => ["DEVIN_MODEL", "DEVIN_PERMISSION_MODE", "DEVIN_SANDBOX"],
  loadStoredSessions,
  loadStoredSessionPreview,
  hasStoredSession,
  loadPlanUsage: loadDevinPlanUsage,
  async createResumeLaunch(session) {
    return {
      cwd: session.cwd,
      args: ["--resume", session.agentSessionId],
    };
  },
  async createSessionLaunch(context) {
    // devin には --append-system-prompt 相当のオプションがないため、位置引数のプロンプトで
    // 最初のユーザーメッセージとして session コンテキストを渡す。`--` でオプション風の語を含む
    // プロンプトも引数として扱い、初期リクエストがあれば同じ最初のメッセージに含める。
    const prompt = await loadSessionContextPrompt(context);
    const args: string[] = [];
    if (context.model !== undefined) {
      args.push("--model", context.model);
    }
    args.push("--", buildFirstUserMessage(prompt, context.initialPrompt));
    const launch = { cwd: context.repoPath, args };
    const existingSessionIds = withDevinStore((db) => listSessionIds(db), new Set<string>());
    return {
      ...launch,
      waitForSessionId: (started) =>
        waitForSessionId(launch, context.sessionId, existingSessionIds, started),
    };
  },
  detectActivityState,
};
