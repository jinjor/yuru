import type { Agent } from "../agents/index.js";

interface TerminalEnvOptions {
  apiSocketPath: string;
  yuruCliPath: string;
  repoPath: string;
  topicId: string | null;
  gitTraceEndpoint: string | null;
}

export function createTerminalEnv(
  baseEnv: Record<string, string | undefined>,
  agents: readonly Agent[],
  options: TerminalEnvOptions,
): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(baseEnv).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

  delete env.NO_COLOR;
  env.TERM = "xterm-256color";
  env.COLORTERM ??= "truecolor";

  const names = agents.flatMap((agent) => agent.listParentSessionEnvNames());
  for (const key of Object.keys(env)) {
    if (names.some((name) => (typeof name === "string" ? name === key : name.test(key)))) {
      delete env[key];
    }
  }

  delete env.AI_AGENT;

  env.YURU_API_SOCKET = options.apiSocketPath;
  env.YURU_CLI = options.yuruCliPath;
  env.YURU_REPO_PATH = options.repoPath;
  delete env.YURU_WORKTREE_PATH;
  delete env.YURU_TOPIC_ID;
  if (options.topicId !== null) {
    env.YURU_TOPIC_ID = options.topicId;
  }
  delete env.GIT_TRACE2_EVENT;
  if (options.gitTraceEndpoint !== null) {
    env.GIT_TRACE2_EVENT = options.gitTraceEndpoint;
  }

  return env;
}
