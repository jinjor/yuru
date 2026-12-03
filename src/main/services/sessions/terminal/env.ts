import type { Agent } from "../../agents/index.js";

export interface TerminalEnvOptions {
  apiSocketPath: string;
  repoPath: string;
  yuruCliPath: string;
  worktreePath: string;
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

  // The embedded terminal is color-capable even if the parent shell opted out.
  delete env.NO_COLOR;
  env.TERM = "xterm-256color";
  env.COLORTERM ??= "truecolor";

  // Yuru always launches a fresh top-level agent session, and every terminal it
  // opens is a fresh top-level place. When Yuru itself runs inside an agent
  // session, that session's markers leak in through the inherited environment.
  // Each agent knows its own. Values the user sets in their shell profile come
  // back, because every terminal starts the user's login shell.
  const names = agents.flatMap((agent) => agent.parentSessionEnvNames());
  for (const key of Object.keys(env)) {
    if (names.some((name) => (typeof name === "string" ? name === key : name.test(key)))) {
      delete env[key];
    }
  }

  // AI_AGENT is a generic marker any hosting agent CLI sets for its child
  // processes (devin_3000-11-1_agent, claude-code_...). A fresh top-level
  // session must not inherit the parent agent's marker.
  delete env.AI_AGENT;

  env.YURU_API_SOCKET = options.apiSocketPath;
  env.YURU_CLI = options.yuruCliPath;
  env.YURU_REPO_PATH = options.repoPath;
  env.YURU_WORKTREE_PATH = options.worktreePath;

  return env;
}
