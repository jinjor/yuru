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

function toFirstUserMessage(contextPrompt: string, initialPrompt: string | undefined): string {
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

// The session a launch created is the new top-level conversation under its
// launch working directory whose transcript recorded the injected context.
// Because the context names the Yuru session, concurrent launches in the same
// repo never match each other's session. The wait has no
// deadline of its own so login/trust screens remain answerable until exit.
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

// When Yuru itself is started inside an Antigravity CLI session, the parent
// session's runtime connection and identity variables leak in.
// ANTIGRAVITY_APP_DATA_DIR stays so the store Yuru reads matches what the child
// writes.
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
    // agy has no --append-system-prompt equivalent; the session context goes
    // as the first user message via --prompt-interactive, with the user's
    // initial request joined into the same message when present.
    const prompt = await loadSessionContextPrompt(context);
    const args: string[] = [];
    if (context.model !== undefined) {
      args.push("--model", context.model);
    }
    args.push("--prompt-interactive", toFirstUserMessage(prompt, context.initialPrompt));
    const launch = { cwd: context.repoPath, args };
    const existingSessionIds = withAntigravityStore((db) => listSessionIds(db), new Set<string>());
    return {
      ...launch,
      waitForSessionId: (started) =>
        waitForSessionId(launch, context.sessionId, existingSessionIds, started),
    };
  },
};
