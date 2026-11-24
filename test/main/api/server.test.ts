import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test, vi, type TestContext } from "vitest";

import {
  createApiRequestHandler,
  getApiSocketPath,
  startApiServer,
} from "../../../src/main/api/server.ts";

type ApiService = Parameters<typeof createApiRequestHandler>[0];

// テストで使うメソッドだけを差し替えた service。ほかは呼ばれたら落ちる。
function apiService(overrides: Partial<ApiService>): ApiService {
  return {
    createTaskWorktreeForRepoPath: async () => {
      throw new Error("must not be called");
    },
    createSessionForWorktreePath: async () => {
      throw new Error("must not be called");
    },
    ...overrides,
  };
}

function request(socketPath: string, value: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    socket.setEncoding("utf8");
    let input = "";

    socket.on("connect", () => {
      socket.write(`${value}\n`);
    });
    socket.on("data", (chunk) => {
      input += chunk;
      const newlineIndex = input.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }
      socket.destroy();
      resolve(JSON.parse(input.slice(0, newlineIndex)));
    });
    socket.on("error", reject);
  });
}

test("getApiSocketPath は YURU_HOME 配下に pid 固有の path を作る", () => {
  vi.stubEnv("YURU_HOME", "/tmp/yuru-home");

  assert.equal(getApiSocketPath(), `/tmp/yuru-home/run/${process.pid}.sock`);
});

// pid が live なら動き続けるプロセスの、そうでなければ終わったプロセスの pid。
async function processId(t: TestContext, live: boolean): Promise<number | undefined> {
  const child = spawn(live ? "sleep" : "true", live ? ["30"] : [], { stdio: "ignore" });
  t.onTestFinished(() => {
    child.kill();
  });
  await once(child, "spawn");
  if (!live) {
    await once(child, "exit");
  }
  return child.pid;
}

test("API server は起動時に、終わったプロセスの socket だけを消す", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-api-cleanup-"));
  const runDir = path.join(tempDir, "run");
  fs.mkdirSync(runDir);
  const deadPid = await processId(t, false);
  const livePid = await processId(t, true);
  for (const name of [`${deadPid}.sock`, `${livePid}.sock`, `${process.pid}.sock`, "other.sock"]) {
    fs.writeFileSync(path.join(runDir, name), "");
  }

  const server = await startApiServer({ socketPath: path.join(runDir, "api.sock") });
  t.onTestFinished(async () => {
    await server.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  assert.deepEqual(
    fs.readdirSync(runDir).sort(),
    [`${livePid}.sock`, `${process.pid}.sock`, "api.sock", "other.sock"].sort(),
  );
});

test("createApiRequestHandler は worktree.create を service に渡す", async () => {
  const calls: unknown[] = [];
  const handler = createApiRequestHandler(
    apiService({
      async createTaskWorktreeForRepoPath(repoPath, branchName) {
        calls.push({ repoPath, branchName });
        return {
          ok: true,
          data: {
            worktreePath: "/repo/.yuru/worktrees/child-task",
            branchName,
          },
        };
      },
    }),
  );

  assert.deepEqual(
    await handler({
      command: "worktree.create",
      args: {
        repoPath: "/repo",
        branchName: "child-task",
      },
    }),
    {
      ok: true,
      data: {
        worktreePath: "/repo/.yuru/worktrees/child-task",
        branchName: "child-task",
      },
    },
  );
  assert.deepEqual(calls, [
    {
      repoPath: "/repo",
      branchName: "child-task",
    },
  ]);
});

test("createApiRequestHandler は worktree.create の不正な引数を拒否する", async () => {
  const handler = createApiRequestHandler(
    apiService({
      async createTaskWorktreeForRepoPath() {
        throw new Error("must not be called");
      },
    }),
  );

  assert.deepEqual(await handler({ command: "worktree.create", args: { branchName: 42 } }), {
    ok: false,
    error: {
      code: "unknown",
      message:
        "worktree.create requires an absolute string repoPath and a string branchName argument.",
    },
  });
  assert.deepEqual(
    await handler({
      command: "worktree.create",
      args: { repoPath: "relative/repo", branchName: "child-task" },
    }),
    {
      ok: false,
      error: {
        code: "unknown",
        message:
          "worktree.create requires an absolute string repoPath and a string branchName argument.",
      },
    },
  );
});

test("createApiRequestHandler は session.create を service に渡す", async () => {
  const calls: unknown[] = [];
  const handler = createApiRequestHandler(
    apiService({
      async createSessionForWorktreePath(worktreePath, provider, initialPrompt, model) {
        calls.push({ worktreePath, provider, initialPrompt, model });
        return {
          ok: true,
          data: {
            worktreePath,
            provider,
            agentSessionId: provider === "codex" ? null : "provider-session-id",
          },
        };
      },
    }),
  );

  assert.deepEqual(
    await handler({
      command: "session.create",
      args: {
        worktreePath: "/repo/.yuru/worktrees/child-task",
        provider: "kimi",
        model: "kimi-code/k3",
        prompt: "Continue from the parent session.\nImplement step 3.",
      },
    }),
    {
      ok: true,
      data: {
        worktreePath: "/repo/.yuru/worktrees/child-task",
        provider: "kimi",
        agentSessionId: "provider-session-id",
      },
    },
  );
  assert.deepEqual(calls, [
    {
      worktreePath: "/repo/.yuru/worktrees/child-task",
      provider: "kimi",
      initialPrompt: "Continue from the parent session.\nImplement step 3.",
      model: "kimi-code/k3",
    },
  ]);
});

test("createApiRequestHandler は session.create の不正な引数を拒否する", async () => {
  const handler = createApiRequestHandler(
    apiService({
      async createSessionForWorktreePath() {
        throw new Error("must not be called");
      },
    }),
  );
  const expected = {
    ok: false,
    error: {
      code: "unknown",
      message:
        "session.create requires an absolute string worktreePath, a supported provider, an optional string prompt, and an optional non-empty string model.",
    },
  };

  assert.deepEqual(
    await handler({
      command: "session.create",
      args: { worktreePath: "/repo/worktree", provider: "other" },
    }),
    expected,
  );
  assert.deepEqual(
    await handler({
      command: "session.create",
      args: { worktreePath: "/repo/worktree", provider: "claude", prompt: 42 },
    }),
    expected,
  );
  assert.deepEqual(
    await handler({
      command: "session.create",
      args: { worktreePath: "/repo/worktree", provider: "claude", model: "" },
    }),
    expected,
  );
  assert.deepEqual(
    await handler({
      command: "session.create",
      args: { worktreePath: "relative/worktree", provider: "claude" },
    }),
    expected,
  );
});

test("API server は 0600 の Unix socket で NDJSON を往復し、停止時に削除する", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-api-server-"));
  const socketPath = path.join(tempDir, "run", "api.sock");
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  fs.writeFileSync(socketPath, "stale");

  const server = await startApiServer({ socketPath });
  t.onTestFinished(async () => {
    await server.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
  assert.deepEqual(await request(socketPath, JSON.stringify({ command: "ping", args: {} })), {
    ok: true,
    data: "pong",
  });
  assert.deepEqual(await request(socketPath, "{"), {
    ok: false,
    error: {
      code: "unknown",
      message: "Invalid JSON request.",
    },
  });
  assert.deepEqual(await request(socketPath, JSON.stringify({ command: "missing", args: {} })), {
    ok: false,
    error: {
      code: "unknown",
      message: "Unknown command: missing",
    },
  });

  await server.stop();
  assert.equal(fs.existsSync(socketPath), false);
});

test("ハンドラが投げた例外は、生のまま知らせ、クライアントにはメッセージだけ返す", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-api-throw-"));
  const socketPath = path.join(tempDir, "run", "api.sock");
  const thrown = new Error("boom");
  const reported: unknown[] = [];
  const server = await startApiServer({
    socketPath,
    handleRequest: () => {
      throw thrown;
    },
    onError: (error) => reported.push(error),
  });
  t.onTestFinished(async () => {
    await server.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  assert.deepEqual(await request(socketPath, JSON.stringify({ command: "ping", args: {} })), {
    ok: false,
    error: { code: "unknown", message: "boom" },
  });
  assert.deepEqual(reported, [thrown]);
});
