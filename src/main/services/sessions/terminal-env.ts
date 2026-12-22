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

  // 親シェルがカラー出力を無効にしていても、組み込みターミナルはカラー表示に対応している。
  delete env.NO_COLOR;
  env.TERM = "xterm-256color";
  env.COLORTERM ??= "truecolor";

  // Yuru は常に新しいトップレベルの agent session を起動し、開く端末もすべて新しいトップレベルの
  // 場所になる。agent session の中で Yuru を動かすと親 session の目印が環境変数から漏れるため、
  // 各 agent が知る変数を消す。どの端末もユーザーのログインシェルを起動するので、シェル設定に
  // 書かれた値は復元される。
  const names = agents.flatMap((agent) => agent.parentSessionEnvNames());
  for (const key of Object.keys(env)) {
    if (names.some((name) => (typeof name === "string" ? name === key : name.test(key)))) {
      delete env[key];
    }
  }

  // AI_AGENT は親 agent CLI が子プロセスに付ける汎用マーカー（devin_3000-11-1_agent、
  // claude-code_... 等）。新しいトップレベル session に親 agent のマーカーを引き継がない。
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
