import type { Agent } from "../agents/index.js";

interface TerminalEnvOptions {
  apiSocketPath: string;
  yuruCliPath: string;
  // 端末を開いた repo のルート。yuru CLI が worktree を作る repo の既定になる。
  repoPath: string;
  // topic の session の端末なら topic の ID。yuru CLI が始める session と作る worktree は、
  // この topic に紐づく。main の素のターミナルなら null。
  topicId: string | null;
  // topic の session の端末なら、git の Trace2 のイベントを送る先 (GIT_TRACE2_EVENT)。Yuru は
  // これで、session が git で直接作った worktree を知る。それ以外なら null。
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
  // 親の Yuru の端末から受け継いだ値を残さない。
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
