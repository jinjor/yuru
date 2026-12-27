import { setTimeout } from "node:timers/promises";
import fs from "fs";
import type { Agent, Launch, StartedAgent, SessionPreview, SessionSnapshot } from "../agent.js";
import { SessionLogWatcher, type PreviewMessage } from "../session-log-watcher.js";
import { normalizeRealPath } from "../real-path.js";
import { readTextFileIfExists } from "../store-utils.js";
import { loadSessionContextPrompt, USER_REQUEST_PREFIX } from "../session-context-prompt.js";
import { antigravityTranscriptPath } from "./paths.js";
import { loadAntigravityPlanUsage } from "./plan-usage.js";
import { extractUserInputContent } from "./transcript.js";
import {
  hasSessionRow,
  listSessionIds,
  readSessionRow,
  readSessionRows,
  withAntigravityStore,
} from "./store.js";

const SESSION_POLL_INTERVAL_MS = 500;
const SESSION_STARTED_MARGIN_MS = 2_000;

function parseAntigravityPreviewMessageEntry(entry: unknown): PreviewMessage | null {
  if (typeof entry !== "object" || entry === null) {
    return null;
  }
  const message = entry as {
    type?: unknown;
    content?: unknown;
    created_at?: unknown;
  };
  if (message.type !== "PLANNER_RESPONSE" || typeof message.content !== "string") {
    return null;
  }
  if (!message.content.trim()) {
    return null;
  }
  return {
    text: message.content,
    timestamp: parseIsoTimestamp(message.created_at),
  };
}

function parseIsoTimestamp(raw: unknown): number {
  if (typeof raw !== "string" || !raw) {
    return 0;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

const sessionLogWatcher = new SessionLogWatcher(parseAntigravityPreviewMessageEntry);

function buildFirstUserMessage(contextPrompt: string, initialPrompt: string | undefined): string {
  return initialPrompt === undefined
    ? contextPrompt
    : `${contextPrompt}\n\n${USER_REQUEST_PREFIX}${initialPrompt}`;
}

async function readTranscriptPreview(agentSessionId: string): Promise<SessionPreview | null> {
  const transcriptPath = antigravityTranscriptPath(agentSessionId);
  if (!fs.existsSync(transcriptPath)) {
    return null;
  }
  return sessionLogWatcher.read(transcriptPath);
}

async function loadStoredSessions(): Promise<SessionSnapshot[]> {
  const rows = withAntigravityStore((db) => readSessionRows(db), []);
  return Promise.all(
    rows.map(async (row) => {
      const preview = await readTranscriptPreview(row.agentSessionId);
      return {
        provider: "antigravity" as const,
        agentSessionId: row.agentSessionId,
        project: row.workDir,
        lastMessage: preview?.lastMessage || row.title || row.preview,
        timestamp: Math.max(row.lastModifiedAt, preview?.timestamp ?? 0),
      };
    }),
  );
}

async function loadStoredSessionPreview(agentSessionId: string): Promise<SessionPreview | null> {
  const preview = await readTranscriptPreview(agentSessionId);
  if (preview) {
    return preview;
  }
  const row = withAntigravityStore((db) => readSessionRow(db, agentSessionId), null);
  return row ? { lastMessage: row.title || row.preview, timestamp: row.lastModifiedAt } : null;
}

async function hasStoredSession(agentSessionId: string): Promise<boolean> {
  return withAntigravityStore((db) => hasSessionRow(db, agentSessionId), false);
}

async function hasSessionMarkerInTranscript(
  agentSessionId: string,
  sessionMarker: string,
): Promise<boolean> {
  const content = await readTextFileIfExists(antigravityTranscriptPath(agentSessionId));
  if (!content) {
    return false;
  }
  for (const line of content.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    const userContent = extractUserInputContent(line);
    if (userContent !== null && userContent.includes(sessionMarker)) {
      return true;
    }
  }
  return false;
}

// 起動した session は、起動時の作業ディレクトリ配下に新しく作られ、注入したコンテキストが
// transcript に記録されたトップレベルの会話。コンテキストに Yuru session ID を含むため、
// 同じ repo で並行起動しても互いの session を誤認しない。ログイン画面や trust 確認に
// 応答できるよう独自のタイムアウトは設けず、プロセス終了まで待つ。
async function waitForSessionId(
  launch: Launch,
  sessionMarker: string,
  existingSessionIds: ReadonlySet<string>,
  started: StartedAgent,
): Promise<string> {
  const launchWorkDir = normalizeRealPath(launch.cwd);
  for (;;) {
    const candidates = withAntigravityStore(
      (db) =>
        readSessionRows(db).filter(
          (row) =>
            !existingSessionIds.has(row.agentSessionId) &&
            (row.lastModifiedAt === 0 ||
              row.lastModifiedAt >= started.startedAt - SESSION_STARTED_MARGIN_MS) &&
            row.workspaceDirs.some((dir) => normalizeRealPath(dir) === launchWorkDir),
        ),
      [],
    );
    for (const candidate of candidates) {
      if (await hasSessionMarkerInTranscript(candidate.agentSessionId, sessionMarker)) {
        return candidate.agentSessionId;
      }
    }
    if (started.terminal.hasExited()) {
      throw new Error("Antigravity exited before creating a session");
    }
    await setTimeout(SESSION_POLL_INTERVAL_MS);
  }
}

// Antigravity CLI session の中から Yuru 自身を起動すると、親 session の接続情報や
// 識別用の環境変数が漏れてくる。ANTIGRAVITY_APP_DATA_DIR は Yuru が読むストアと
// 子プロセスが書くストアを一致させるため残す。
const PARENT_SESSION_ENV_NAMES = [
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_TRAJECTORY_ID",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_SOURCE_METADATA",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CSRF_TOKEN",
  "ANTIGRAVITY_AGENTAPI_EXE",
  "ANTIGRAVITY_LS_VERSION",
  "ANTIGRAVITY_PROJECT_ID",
];

export const agent: Agent = {
  id: "antigravity",
  command: "agy",
  parentSessionEnvNames: () => PARENT_SESSION_ENV_NAMES,
  loadStoredSessions,
  loadStoredSessionPreview,
  hasStoredSession,
  loadPlanUsage: loadAntigravityPlanUsage,
  async createResumeLaunch(session) {
    return {
      cwd: session.cwd,
      args: ["--conversation", session.agentSessionId],
    };
  },
  async createSessionLaunch(context) {
    // agy には --append-system-prompt 相当のオプションがないため、--prompt-interactive で
    // 最初のユーザーメッセージとして session コンテキストを渡し、初期リクエストがあれば同じメッセージに結合する。
    const prompt = await loadSessionContextPrompt(context);
    const args: string[] = [];
    if (context.model !== undefined) {
      args.push("--model", context.model);
    }
    args.push("--prompt-interactive", buildFirstUserMessage(prompt, context.initialPrompt));
    const launch = { cwd: context.repoPath, args };
    const existingSessionIds = withAntigravityStore((db) => listSessionIds(db), new Set<string>());
    return {
      ...launch,
      waitForSessionId: (started) =>
        waitForSessionId(launch, context.sessionId, existingSessionIds, started),
    };
  },
};
