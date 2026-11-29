import { setTimeout } from "node:timers/promises";
import fs from "fs";
import path from "path";
import { streamRipgrepLineMatches } from "../../infra/ripgrep.js";
import type { PendingSession, SessionPreview, Agent, SessionSnapshot } from "../agent.js";
import { isStoppedAtRateLimit } from "../rate-limit-stop.js";
import { classifyKimiSessionLogLine } from "./rate-limit-stop.js";
import { parseJsonLinesAs, readTextFileIfExists } from "../store-utils.js";
import type { WorktreeSessionHint } from "../session-detection.js";
import {
  loadWorktreeContextPrompt,
  USER_REQUEST_PREFIX,
  WORKTREE_CONTEXT_PROMPT_MARKER,
} from "../worktree-context-prompt.js";
import { hasTerminalControlCharacter, submitTerminalInput } from "../../terminal/terminal-input.js";
import {
  kimiSessionIndexPath,
  kimiSessionStatePath,
  kimiSessionLogPath,
  kimiSessionsDir,
  kimiWireLogPath,
} from "./paths.js";
import { loadKimiPlanUsage } from "./plan-usage.js";
import {
  detectKimiMentionHints,
  detectKimiWorkDirHint,
  normalizeRealPath,
  normalizeWorktreePaths,
  type KimiStoredSessionRef,
} from "./session-detection.js";

interface KimiSessionState {
  title: string;
  lastPrompt: string;
  createdAt: string;
  updatedAt: string;
}

// Kimi has no model-facing initial-message input for its interactive TUI yet:
// https://github.com/MoonshotAI/kimi-code/issues/2507
// The request therefore rides in a user message behind USER_REQUEST_PREFIX.

// Kimi prints "No session yet — one will be created on your first message."
// once its session-less editor is ready. Only the opening words are matched so
// the notice is still found when a narrow terminal wraps it.
const KIMI_TUI_READY_MARKER = "No session yet";
const TUI_READY_POLL_INTERVAL_MS = 300;

function toKimiUserMessage(initialPrompt: string): string {
  if (hasTerminalControlCharacter(initialPrompt)) {
    throw new Error(
      "Initial prompts sent through a terminal may contain tabs and line feeds, but no other terminal control characters.",
    );
  }
  return `${USER_REQUEST_PREFIX}${initialPrompt}`;
}

const sessionRefsById = new Map<string, KimiStoredSessionRef>();

function parseKimiSessionIndexEntry(entry: unknown): KimiStoredSessionRef | null {
  if (typeof entry !== "object" || entry === null) {
    return null;
  }
  const maybeEntry = entry as {
    sessionId?: unknown;
    sessionDir?: unknown;
    workDir?: unknown;
  };
  if (
    typeof maybeEntry.sessionId !== "string" ||
    typeof maybeEntry.sessionDir !== "string" ||
    typeof maybeEntry.workDir !== "string"
  ) {
    return null;
  }
  return {
    agentSessionId: maybeEntry.sessionId,
    sessionDir: maybeEntry.sessionDir,
    workDir: maybeEntry.workDir,
  };
}

function parseKimiSessionState(value: unknown): KimiSessionState | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const maybeState = value as {
    title?: unknown;
    lastPrompt?: unknown;
    createdAt?: unknown;
    updatedAt?: unknown;
  };
  return {
    title: typeof maybeState.title === "string" ? maybeState.title : "",
    lastPrompt: typeof maybeState.lastPrompt === "string" ? maybeState.lastPrompt : "",
    createdAt: typeof maybeState.createdAt === "string" ? maybeState.createdAt : "",
    updatedAt: typeof maybeState.updatedAt === "string" ? maybeState.updatedAt : "",
  };
}

function parseKimiTimestamp(raw: string): number {
  if (!raw) {
    return 0;
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

async function readKimiSessionIndex(): Promise<KimiStoredSessionRef[]> {
  const content = await readTextFileIfExists(kimiSessionIndexPath());
  if (!content) {
    return [];
  }
  const entries = parseJsonLinesAs(content, parseKimiSessionIndexEntry);
  for (const entry of entries) {
    sessionRefsById.set(entry.agentSessionId, entry);
  }
  return entries;
}

async function findKimiSessionRef(agentSessionId: string): Promise<KimiStoredSessionRef | null> {
  const cached = sessionRefsById.get(agentSessionId);
  if (cached && fs.existsSync(cached.sessionDir)) {
    return cached;
  }
  const entry = (await readKimiSessionIndex()).find(
    (candidate) => candidate.agentSessionId === agentSessionId,
  );
  return entry && fs.existsSync(entry.sessionDir) ? entry : null;
}

async function readKimiSessionState(sessionDir: string): Promise<KimiSessionState | null> {
  const content = await readTextFileIfExists(kimiSessionStatePath(sessionDir));
  if (!content) {
    return null;
  }
  try {
    return parseKimiSessionState(JSON.parse(content));
  } catch {
    return null;
  }
}

function toSessionPreview(state: KimiSessionState): SessionPreview {
  return {
    lastMessage: state.lastPrompt || state.title,
    timestamp: Math.max(parseKimiTimestamp(state.updatedAt), parseKimiTimestamp(state.createdAt)),
  };
}

async function listExistingSessionIds(): Promise<Set<string>> {
  return new Set((await readKimiSessionIndex()).map((entry) => entry.agentSessionId));
}

async function loadStoredSessions(): Promise<SessionSnapshot[]> {
  const entries = await readKimiSessionIndex();
  return Promise.all(
    entries.map(async (entry) => {
      const state = await readKimiSessionState(entry.sessionDir);
      return {
        provider: "kimi",
        agentSessionId: entry.agentSessionId,
        project: entry.workDir,
        lastMessage: state ? toSessionPreview(state).lastMessage : "",
        timestamp: state ? toSessionPreview(state).timestamp : 0,
      } satisfies SessionSnapshot;
    }),
  );
}

async function loadStoredSessionPreview(agentSessionId: string): Promise<SessionPreview | null> {
  const entry = await findKimiSessionRef(agentSessionId);
  if (!entry) {
    return null;
  }
  const state = await readKimiSessionState(entry.sessionDir);
  return state ? toSessionPreview(state) : null;
}

async function isStoppedByRateLimit(agentSessionId: string): Promise<boolean> {
  const entry = await findKimiSessionRef(agentSessionId);
  return entry === null
    ? false
    : isStoppedAtRateLimit(kimiSessionLogPath(entry.sessionDir), classifyKimiSessionLogLine);
}

async function hasStoredSession(agentSessionId: string): Promise<boolean> {
  return (await findKimiSessionRef(agentSessionId)) !== null;
}

async function loadWorktreeSessionHints(
  worktreePaths: readonly string[],
): Promise<WorktreeSessionHint[]> {
  if (worktreePaths.length === 0) {
    return [];
  }

  const entries = await readKimiSessionIndex();
  const hints: WorktreeSessionHint[] = [];
  const worktrees = normalizeWorktreePaths(worktreePaths);
  for (const entry of entries) {
    const hint = detectKimiWorkDirHint(entry, worktrees);
    if (hint) {
      hints.push(hint);
    }
  }

  const sessionsDir = kimiSessionsDir();
  if (!fs.existsSync(sessionsDir)) {
    return hints;
  }

  const refsBySessionDir = new Map(
    entries.map((entry) => [path.resolve(entry.sessionDir), entry] as const),
  );
  await streamRipgrepLineMatches(
    [
      "--fixed-strings",
      "--hidden",
      "--glob",
      "wire.jsonl",
      "--regexp",
      WORKTREE_CONTEXT_PROMPT_MARKER,
      "--",
      sessionsDir,
    ],
    sessionsDir,
    (filePath, lines) => {
      // wire.jsonl lives at <sessionDir>/agents/main/wire.jsonl.
      const sessionDir = path.resolve(path.dirname(filePath), "..", "..");
      const ref = refsBySessionDir.get(sessionDir);
      if (!ref) {
        return;
      }
      hints.push(
        ...detectKimiMentionHints(
          ref,
          lines.map((line) => line.text),
          worktreePaths,
        ),
      );
    },
  );

  return hints;
}

async function waitForSessionId(pending: PendingSession): Promise<string> {
  const initialInput = pending.initialInput;
  if (initialInput === null) {
    throw new Error("Kimi session initialization requires worktree context");
  }
  await waitForInitialInputReady(pending);

  // The first message is what creates the session, so sending the worktree
  // context and finding the session it produced are one step. Delivery counts
  // as done only once that context is recorded, which also lets the runtime
  // send the requested task afterwards without resending the context.
  let createdAgentSessionId: string | null = null;
  const delivered = await submitTerminalInput(
    {
      write(data) {
        if (pending.ptyTerminal.hasExited()) {
          throw new Error("Kimi exited before creating a session");
        }
        pending.ptyTerminal.write(data);
      },
    },
    initialInput,
    {
      verify: async () => {
        if (pending.ptyTerminal.hasExited()) {
          throw new Error("Kimi exited before creating a session");
        }
        createdAgentSessionId = await findSessionRecordingInput(pending, initialInput);
        return createdAgentSessionId !== null;
      },
    },
  );
  if (!delivered || createdAgentSessionId === null) {
    throw new Error("Kimi did not record the worktree context sent as its first message");
  }
  return createdAgentSessionId;
}

// The session this launch created is the new one under its workDir that
// recorded the context we sent. Every worktree of a repository launches Kimi in
// the repository root, so two launches can create a session under the same
// workDir at once; the recorded context is what tells them apart.
async function findSessionRecordingInput(
  pending: PendingSession,
  initialInput: string,
): Promise<string | null> {
  // The index records workDir realpath-resolved; compare normalized paths.
  const launchWorkDir = normalizeRealPath(pending.launchCwd);
  for (const entry of await readKimiSessionIndex()) {
    if (
      pending.existingAgentSessionIds.has(entry.agentSessionId) ||
      normalizeRealPath(entry.workDir) !== launchWorkDir
    ) {
      continue;
    }
    if (await hasRecordedInitialInput(entry.agentSessionId, initialInput)) {
      return entry.agentSessionId;
    }
  }
  return null;
}

// A workspace-trust or login screen is rendered before this notice and waits
// for the user to answer it, so this wait has no deadline of its own; only the
// process exiting ends it. Waiting for the notice also keeps the worktree
// context out of those screens.
async function waitForInitialInputReady(pending: PendingSession): Promise<void> {
  for (;;) {
    if (pending.ptyTerminal.hasExited()) {
      throw new Error("Kimi exited before accepting initial input");
    }
    const screen = await pending.ptyTerminal.serializeScreen();
    if (screen.includes(KIMI_TUI_READY_MARKER)) {
      return;
    }
    await setTimeout(TUI_READY_POLL_INTERVAL_MS);
  }
}

async function hasRecordedInitialInput(
  agentSessionId: string,
  initialInput: string,
): Promise<boolean> {
  const entry = await findKimiSessionRef(agentSessionId);
  if (!entry) {
    return false;
  }
  const content = await readTextFileIfExists(kimiWireLogPath(entry.sessionDir));
  if (!content) {
    return false;
  }
  // Kimi trims the editor value when it submits a user message.
  const recordedInput = initialInput.trim();
  // The wire log stores messages as JSON; check both the raw text and its
  // JSON-escaped form so prompts with quotes or newlines still match.
  return (
    content.includes(recordedInput) || content.includes(JSON.stringify(recordedInput).slice(1, -1))
  );
}

export const agent: Agent = {
  definition: {
    id: "kimi",
    label: "Kimi",
  },
  command: "kimi",
  resolvesSessionIdLazily: true,
  loadStoredSessions,
  loadStoredSessionPreview,
  loadWorktreeSessionHints,
  hasStoredSession,
  isStoppedByRateLimit,
  loadPlanUsage: loadKimiPlanUsage,
  async createResumeLaunch(session) {
    // kimi refuses to resume unless the process cwd equals the session's
    // recorded workDir, so resume exactly where the session was recorded.
    return {
      cwd: session.cwd,
      args: ["--session", session.agentSessionId],
      worktreePath: session.project,
    };
  },
  async createWorktreeLaunch(context) {
    // kimi has no --append-system-prompt equivalent, so the worktree context
    // prompt is delivered as the first user message typed into the PTY.
    return {
      cwd: context.repoPath,
      args: context.model === undefined ? [] : ["--model", context.model],
      worktreePath: context.worktreePath,
      initialInput: await loadWorktreeContextPrompt(context),
      initialPrompt:
        context.initialPrompt === undefined ? undefined : toKimiUserMessage(context.initialPrompt),
      existingAgentSessionIds: await listExistingSessionIds(),
    };
  },
  waitForSessionId,
  hasRecordedInitialInput,
};
