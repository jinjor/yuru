import assert from "node:assert/strict";
import { test } from "vitest";
import { Agents } from "../../../../src/main/services/agents/agents.ts";
import { Errors } from "../../../../src/main/services/errors/errors.ts";
import { createTerminalEnv } from "../../../../src/main/services/sessions/terminal-env.ts";

const agents = new Agents({ errors: new Errors({ onNoticesChanged: () => {} }) }).listAgents();

const terminalEnvOptions = {
  apiSocketPath: "/tmp/yuru/run/123.sock",
  repoPath: "/repo",
  yuruCliPath: "/app/scripts/yuru-cli/index.mjs",
  topicId: null,
  gitTraceEndpoint: null,
};

test("createTerminalEnv は親プロセスの NO_COLOR を引き継がない", () => {
  const env = createTerminalEnv(
    {
      HOME: "/tmp/example",
      NO_COLOR: "1",
      TERM: "dumb",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.NO_COLOR, undefined);
  assert.equal(env.TERM, "xterm-256color");
  assert.equal(env.COLORTERM, "truecolor");
  assert.equal(env.HOME, "/tmp/example");
});

test("createTerminalEnv は既存の COLORTERM を維持する", () => {
  const env = createTerminalEnv(
    {
      COLORTERM: "24bit",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.COLORTERM, "24bit");
});

test("createTerminalEnv は親の Claude セッションの子セッションマーカーを渡さない", () => {
  const env = createTerminalEnv(
    {
      HOME: "/tmp/example",
      CLAUDECODE: "1",
      CLAUDE_CODE_CHILD_SESSION: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_SESSION_ID: "parent-session",
      CLAUDE_CODE_EXECPATH: "/parent/claude",
      CLAUDE_CODE_SSE_PORT: "12345",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.HOME, "/tmp/example");
  assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.CLAUDE_CODE_CHILD_SESSION, undefined);
  assert.equal(env.CLAUDE_CODE_ENTRYPOINT, undefined);
  assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(env.CLAUDE_CODE_EXECPATH, undefined);
  assert.equal(env.CLAUDE_CODE_SSE_PORT, undefined);
});

test("createTerminalEnv は親の Codex thread/session 情報を渡さない", () => {
  const env = createTerminalEnv(
    {
      CODEX_HOME: "/tmp/codex-home",
      CODEX_THREAD_ID: "parent-thread",
      CODEX_SESSION_ID: "parent-session",
      CODEX_CONVERSATION_ID: "parent-conversation",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.CODEX_HOME, "/tmp/codex-home");
  assert.equal(env.CODEX_THREAD_ID, undefined);
  assert.equal(env.CODEX_SESSION_ID, undefined);
  assert.equal(env.CODEX_CONVERSATION_ID, undefined);
});

test("createTerminalEnv は親の devin session の設定を渡さない", () => {
  const env = createTerminalEnv(
    {
      CHISEL_SESSION_DB: "/tmp/parent-sessions.db",
      DEVIN_MODEL: "swe-2-high",
      DEVIN_PERMISSION_MODE: "dangerous",
      DEVIN_SANDBOX: "1",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.DEVIN_MODEL, undefined);
  assert.equal(env.DEVIN_PERMISSION_MODE, undefined);
  assert.equal(env.DEVIN_SANDBOX, undefined);
  // session store の場所は Yuru の読む側と子の書く側で一致させるため残す
  assert.equal(env.CHISEL_SESSION_DB, "/tmp/parent-sessions.db");
});

test("createTerminalEnv は親の Antigravity session 由来の環境変数を渡さない", () => {
  const env = createTerminalEnv(
    {
      ANTIGRAVITY_AGENT: "1",
      ANTIGRAVITY_TRAJECTORY_ID: "traj-1",
      ANTIGRAVITY_CONVERSATION_ID: "conv-1",
      ANTIGRAVITY_SOURCE_METADATA: "{}",
      ANTIGRAVITY_LS_ADDRESS: "localhost:52810",
      ANTIGRAVITY_CSRF_TOKEN: "secret-token",
      ANTIGRAVITY_AGENTAPI_EXE: "/Users/example/.local/bin/agy",
      ANTIGRAVITY_LS_VERSION: "cli-1.5.15",
      ANTIGRAVITY_PROJECT_ID: "default-cli-project",
      ANTIGRAVITY_APP_DATA_DIR: "/tmp/antigravity-data",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.ANTIGRAVITY_AGENT, undefined);
  assert.equal(env.ANTIGRAVITY_TRAJECTORY_ID, undefined);
  assert.equal(env.ANTIGRAVITY_CONVERSATION_ID, undefined);
  assert.equal(env.ANTIGRAVITY_SOURCE_METADATA, undefined);
  assert.equal(env.ANTIGRAVITY_LS_ADDRESS, undefined);
  assert.equal(env.ANTIGRAVITY_CSRF_TOKEN, undefined);
  assert.equal(env.ANTIGRAVITY_AGENTAPI_EXE, undefined);
  assert.equal(env.ANTIGRAVITY_LS_VERSION, undefined);
  assert.equal(env.ANTIGRAVITY_PROJECT_ID, undefined);
  // store の場所は Yuru の読む側と子の書く側で一致させるため残す
  assert.equal(env.ANTIGRAVITY_APP_DATA_DIR, "/tmp/antigravity-data");
});

test("createTerminalEnv は親 agent の AI_AGENT マーカーを渡さない", () => {
  const env = createTerminalEnv({ AI_AGENT: "devin_3000-11-1_agent" }, agents, terminalEnvOptions);
  assert.equal(env.AI_AGENT, undefined);
});

test("createTerminalEnv は Yuru API と CLI と repo の位置、topic の ID を注入する", () => {
  const env = createTerminalEnv({}, agents, { ...terminalEnvOptions, topicId: "topic-1" });

  assert.equal(env.YURU_API_SOCKET, terminalEnvOptions.apiSocketPath);
  assert.equal(env.YURU_CLI, terminalEnvOptions.yuruCliPath);
  assert.equal(env.YURU_REPO_PATH, "/repo");
  assert.equal(env.YURU_TOPIC_ID, "topic-1");
});

test("createTerminalEnv は親の Yuru の端末から受け継いだ repo・worktree・topic の値を残さない", () => {
  const env = createTerminalEnv(
    {
      YURU_REPO_PATH: "/parent",
      YURU_WORKTREE_PATH: "/parent/.yuru/worktrees/parent-task",
      YURU_TOPIC_ID: "parent-topic",
    },
    agents,
    terminalEnvOptions,
  );

  assert.equal(env.YURU_REPO_PATH, "/repo");
  assert.equal(env.YURU_WORKTREE_PATH, undefined);
  assert.equal(env.YURU_TOPIC_ID, undefined);
});

test("createTerminalEnv は topic の session の端末にだけ Trace2 の送り先を渡し、受け継いだ値は残さない", () => {
  const inherited = { GIT_TRACE2_EVENT: "af_unix:stream:/tmp/parent.sock" };

  const session = createTerminalEnv(inherited, agents, {
    ...terminalEnvOptions,
    topicId: "topic-1",
    gitTraceEndpoint: "af_unix:stream:/tmp/session.sock",
  });
  const shell = createTerminalEnv(inherited, agents, terminalEnvOptions);

  assert.equal(session.GIT_TRACE2_EVENT, "af_unix:stream:/tmp/session.sock");
  assert.equal(shell.GIT_TRACE2_EVENT, undefined);
});
