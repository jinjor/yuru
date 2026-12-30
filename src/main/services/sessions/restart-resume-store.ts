import fs from "fs";
import path from "path";
import Type, { type Static } from "typebox";
import { Compile } from "typebox/compile";
import { isErrnoException } from "../../infra/errno.js";
import { writeJsonFile } from "../../infra/json-file.js";
import { getYuruHome } from "../../yuru-paths.js";

const RESTART_RESUME_FILE = "restart-resume-sessions.json";
const RESTART_RESUME_TTL_MS = 5 * 60 * 1000;

const RestartResumeTargetSchema = Type.Object({
  topicId: Type.String({ minLength: 1 }),
  sessionId: Type.String({ minLength: 1 }),
});
export type RestartResumeTarget = Static<typeof RestartResumeTargetSchema>;

const RestartResumeFileSchema = Type.Object({
  savedAt: Type.Number(),
  sessions: Type.Array(RestartResumeTargetSchema),
});

const restartResumeFileValidator = Compile(RestartResumeFileSchema);

type RestartResumeConsumeResult =
  | { kind: "none" }
  | { kind: "expired" }
  | { kind: "invalid"; error: unknown }
  | { kind: "targets"; targets: RestartResumeTarget[] };

function getStorePath(): string {
  return path.join(getYuruHome(), RESTART_RESUME_FILE);
}

function removeStoreFile(storePath: string): void {
  try {
    fs.rmSync(storePath, { force: true });
  } catch {
    return;
  }
}

function deduplicateTargets(targets: readonly RestartResumeTarget[]): RestartResumeTarget[] {
  const unique: RestartResumeTarget[] = [];
  const seenByTopic = new Map<string, Set<string>>();
  for (const target of targets) {
    let seenSessions = seenByTopic.get(target.topicId);
    if (!seenSessions) {
      seenSessions = new Set();
      seenByTopic.set(target.topicId, seenSessions);
    }
    if (seenSessions.has(target.sessionId)) {
      continue;
    }
    seenSessions.add(target.sessionId);
    unique.push(target);
  }
  return unique;
}

function parseRestartResumeFile(
  text: string,
  storePath: string,
  now: number,
): RestartResumeConsumeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { kind: "invalid", error };
  }

  if (
    !restartResumeFileValidator.Check(parsed) ||
    !Number.isFinite(parsed.savedAt) ||
    parsed.savedAt <= 0
  ) {
    return {
      kind: "invalid",
      error: new Error(`Restart resume data (${storePath}) is not in the expected format.`),
    };
  }

  const ageMs = now - parsed.savedAt;
  if (ageMs < 0) {
    return {
      kind: "invalid",
      error: new Error(`Restart resume data (${storePath}) has a future timestamp.`),
    };
  }
  if (ageMs > RESTART_RESUME_TTL_MS) {
    return { kind: "expired" };
  }

  const targets = deduplicateTargets(parsed.sessions);
  return targets.length === 0 ? { kind: "none" } : { kind: "targets", targets };
}

export function saveRestartResumeTargets(
  targets: readonly RestartResumeTarget[],
  now = Date.now(),
): void {
  const storePath = getStorePath();
  const uniqueTargets = deduplicateTargets(targets);
  if (uniqueTargets.length === 0) {
    fs.rmSync(storePath, { force: true });
    return;
  }
  writeJsonFile(storePath, {
    savedAt: now,
    sessions: uniqueTargets,
  });
}

export function consumeRestartResumeTargets(now = Date.now()): RestartResumeConsumeResult {
  const storePath = getStorePath();
  let text: string;
  try {
    text = fs.readFileSync(storePath, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return { kind: "none" };
    }
    removeStoreFile(storePath);
    return { kind: "invalid", error };
  }

  removeStoreFile(storePath);
  return parseRestartResumeFile(text, storePath, now);
}
