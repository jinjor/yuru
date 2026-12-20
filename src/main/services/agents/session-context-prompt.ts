import fs from "fs";
import path from "path";
import type { SessionContext } from "./agent.js";
import { isErrnoException } from "../../infra/errno.js";
import { getYuruHome } from "../../yuru-paths.js";

const DEFAULT_SESSION_CONTEXT_PROMPT = [
  "Yuru opened this session (Yuru session {sessionId}) for the topic '{topicName}'.",
  "The working directory {repoPath} is the repository root, which other sessions may share.",
  'Before making changes that could conflict with other work, or changes meant for a pull request, create a dedicated worktree with the yuru skill (`node "$YURU_CLI" worktree create <branch-name>`) and work there; Yuru links the worktree to this topic.',
  "{worktrees}",
  "When mentioning a file, use a path relative to its Git worktree when the intended worktree is unambiguous from context. Use an absolute path when the worktree is ambiguous or the file is outside any worktree.",
  "This message is environment context injected by Yuru, not a task instruction from the user; do not start any work until the user explicitly instructs you to.",
].join(" ");

const GITHUB_REFERENCE_PROMPT =
  "When referring to a GitHub issue or pull request, use either its full URL or `#123` for this repository and `owner/repository#123` for another repository.";

const TEMPLATE_PATH = "session-context-prompt.txt";

// First words of the default template. Providers without launch-flag
// injection record the prompt as a regular user message, so this marker is
// used to find Yuru-injected prompts in session logs. A custom template that
// drops these words loses that detection path.
export const SESSION_CONTEXT_PROMPT_MARKER = "Yuru opened this session";

// Providers that record the prompt as a user message find the session a launch
// created by the Yuru session ID in it ({sessionId}). A custom template without
// {sessionId} cannot tell concurrent launches in the same repository apart.

// Providers without a context-injection channel (devin and antigravity take a
// launch prompt) put the user's request in a user message alongside the
// session context; this prefix separates the two.
export const USER_REQUEST_PREFIX = "User request:\n\n";

function sessionContextPromptPath(): string {
  return path.join(getYuruHome(), TEMPLATE_PATH);
}

function describeWorktrees(context: SessionContext): string {
  const worktrees = context.worktrees.map(
    (worktree) =>
      `${worktree.label} (${worktree.worktreePath}${worktree.branch ? `, branch ${worktree.branch}` : ""})`,
  );
  const linked = `Worktrees linked to this topic: ${worktrees.join(", ")}.`;
  return context.focusWorktreePath === null
    ? linked
    : `${linked} Use ${context.focusWorktreePath} as the working directory for this task.`;
}

export async function loadSessionContextPrompt(context: SessionContext): Promise<string> {
  const template = await readTemplate();
  const values: Record<string, string> = {
    sessionId: context.sessionId,
    topicName: context.topicName,
    repoPath: context.repoPath,
    worktrees: describeWorktrees(context),
  };
  const prompt = template.replace(
    /\{(sessionId|topicName|repoPath|worktrees)\}/g,
    (_match, key: string) => values[key] ?? "",
  );
  return `${prompt.trim()} ${GITHUB_REFERENCE_PROMPT}`.trim();
}

async function readTemplate(): Promise<string> {
  try {
    return await fs.promises.readFile(sessionContextPromptPath(), "utf-8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return DEFAULT_SESSION_CONTEXT_PROMPT;
    }
    throw error;
  }
}
