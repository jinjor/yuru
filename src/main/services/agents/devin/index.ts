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
  queryDevinStore,
} from "./store.js";

const SESSION_POLL_INTERVAL_MS = 500;
const SESSION_STARTED_MARGIN_MS = 2_000;

function detectActivityState(
  _terminalTitle: string,
  readVisibleText: () => string,
): AgentActivityState | null {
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

function buildFirstUserMessage(contextPrompt: string, initialPrompt: string | undefined): string {
  return initialPrompt === undefined
    ? contextPrompt
    : `${contextPrompt}\n\n${USER_REQUEST_PREFIX}${initialPrompt}`;
}

async function loadStoredSessions(): Promise<SessionSnapshot[]> {
  return queryDevinStore(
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
  return queryDevinStore((db) => {
    const message = readLastAssistantMessage(db, agentSessionId);
    if (message) {
      return { lastMessage: message.text, timestamp: message.timestamp };
    }
    const row = readSessionRow(db, agentSessionId);
    return row ? { lastMessage: row.title, timestamp: row.lastActivityAt } : null;
  }, null);
}

async function hasStoredSession(agentSessionId: string): Promise<boolean> {
  return queryDevinStore((db) => hasSessionRow(db, agentSessionId), false);
}

async function waitForSessionId(
  launch: Launch,
  sessionMarker: string,
  existingSessionIds: ReadonlySet<string>,
  started: StartedAgent,
): Promise<string> {
  const launchWorkDir = normalizeRealPath(launch.cwd);
  for (;;) {
    const found = queryDevinStore((db) => {
      const candidates = readSessionRows(db).filter(
        (row) =>
          !existingSessionIds.has(row.agentSessionId) &&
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
  listParentSessionEnvNames: () => ["DEVIN_MODEL", "DEVIN_PERMISSION_MODE", "DEVIN_SANDBOX"],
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
    const prompt = await loadSessionContextPrompt(context);
    const args: string[] = [];
    if (context.model !== undefined) {
      args.push("--model", context.model);
    }
    args.push("--", buildFirstUserMessage(prompt, context.initialPrompt));
    const launch = { cwd: context.repoPath, args };
    const existingSessionIds = queryDevinStore((db) => listSessionIds(db), new Set<string>());
    return {
      ...launch,
      waitForSessionId: (started) =>
        waitForSessionId(launch, context.sessionId, existingSessionIds, started),
    };
  },
  detectActivityState,
};
