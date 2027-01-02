import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test, vi, type TestContext } from "vitest";

import { createApiRequestHandler } from "../../../src/main/api/handler.ts";
import { getApiSocketPath, startApiServer } from "../../../src/main/api/server.ts";

type ApiHandlers = Parameters<typeof createApiRequestHandler>[0];

// テストで使うコマンドだけを差し替えたハンドラ表。ほかは呼ばれたら落ちる。
function apiHandlers(overrides: Partial<ApiHandlers>): ApiHandlers {
  return {
    "session.create": async () => {
      throw new Error("must not be called");
    },
    "review.mark": async () => {
      throw new Error("must not be called");
    },
    "review.unmark": async () => {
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

test("createApiRequestHandler は ping と session.create を処理する", async () => {
  const calls: unknown[] = [];
  const handler = createApiRequestHandler(
    apiHandlers({
      async "session.create"(args) {
        calls.push(args);
        return {
          ok: true,
          data: { topicId: args.topicId ?? "new-topic", provider: args.provider },
        };
      },
    }),
  );

  assert.deepEqual(await handler({ command: "ping", args: {} }), { ok: true, data: "pong" });

  assert.deepEqual(
    await handler({
      command: "session.create",
      args: {
        topicId: "topic-1",
        provider: "devin",
        model: "selected-model",
        prompt: "Continue from the parent session.\nImplement step 3.",
      },
    }),
    { ok: true, data: { topicId: "topic-1", provider: "devin" } },
  );
  await handler({
    command: "session.create",
    args: { repoPath: "/other-repo", topicName: "New feature", provider: "claude" },
  });
  assert.deepEqual(calls, [
    {
      topicId: "topic-1",
      provider: "devin",
      model: "selected-model",
      prompt: "Continue from the parent session.\nImplement step 3.",
    },
    {
      repoPath: "/other-repo",
      topicName: "New feature",
      provider: "claude",
    },
  ]);
});

test("createApiRequestHandler は session.create の不正な引数を拒否する", async () => {
  const handler = createApiRequestHandler(apiHandlers({}));

  for (const args of [
    { repoPath: "/repo", topicName: "New feature", provider: "other" },
    { repoPath: "/repo", topicName: "New feature", provider: "claude", prompt: 42 },
    { repoPath: "/repo", topicName: "New feature", provider: "claude", model: "" },
    { repoPath: "relative/repo", topicName: "New feature", provider: "claude" },
    { provider: "claude" },
    { topicId: "", provider: "claude" },
    { repoPath: "/repo", provider: "claude" },
    { repoPath: "/repo", topicName: "", provider: "claude" },
    { repoPath: "/repo", topicName: "   ", provider: "claude" },
    { topicId: "topic-1", topicName: "New feature", provider: "claude" },
    { topicId: "topic-1", repoPath: "/other-repo", provider: "claude" },
  ]) {
    const result = await handler({ command: "session.create", args });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /^Invalid arguments for session\.create:/);
  }
});

test("createApiRequestHandler は review.mark と review.unmark をハンドラに渡す", async () => {
  const markCalls: unknown[] = [];
  const unmarkCalls: unknown[] = [];
  const handler = createApiRequestHandler(
    apiHandlers({
      async "review.mark"(args) {
        markCalls.push(args);
        return { ok: true, data: { paths: args.paths } };
      },
      async "review.unmark"(args) {
        unmarkCalls.push(args);
        return { ok: true, data: { paths: args.paths } };
      },
    }),
  );

  assert.deepEqual(
    await handler({
      command: "review.mark",
      args: {
        worktreePath: "/repo/.yuru/worktrees/task",
        paths: ["test/a.test.ts", "test/b.test.ts"],
        scope: "staged",
      },
    }),
    { ok: true, data: { paths: ["test/a.test.ts", "test/b.test.ts"] } },
  );
  assert.deepEqual(
    await handler({
      command: "review.unmark",
      args: {
        worktreePath: "/repo/.yuru/worktrees/task",
        paths: ["test/a.test.ts"],
      },
    }),
    { ok: true, data: { paths: ["test/a.test.ts"] } },
  );
  assert.deepEqual(markCalls, [
    {
      worktreePath: "/repo/.yuru/worktrees/task",
      paths: ["test/a.test.ts", "test/b.test.ts"],
      scope: "staged",
    },
  ]);
  assert.deepEqual(unmarkCalls, [
    {
      worktreePath: "/repo/.yuru/worktrees/task",
      paths: ["test/a.test.ts"],
    },
  ]);
});

test("createApiRequestHandler は review.mark と review.unmark の不正な引数を拒否する", async () => {
  const handler = createApiRequestHandler(apiHandlers({}));

  for (const args of [
    { worktreePath: "relative/worktree", paths: ["a.ts"] },
    { paths: ["a.ts"] },
    { worktreePath: "/repo/worktree", paths: [] },
    { worktreePath: "/repo/worktree", paths: [""] },
    { worktreePath: "/repo/worktree", paths: "a.ts" },
    { worktreePath: "/repo/worktree", paths: ["a.ts"], scope: "invalid" },
  ]) {
    const result = await handler({ command: "review.mark", args });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /^Invalid arguments for review\.mark:/);
  }

  for (const args of [
    { worktreePath: "relative/worktree", paths: ["a.ts"] },
    { paths: ["a.ts"] },
    { worktreePath: "/repo/worktree", paths: [] },
    { worktreePath: "/repo/worktree", paths: [""] },
    { worktreePath: "/repo/worktree", paths: "a.ts" },
  ]) {
    const result = await handler({ command: "review.unmark", args });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /^Invalid arguments for review\.unmark:/);
  }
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
      message: "Invalid JSON request.",
    },
  });
  assert.deepEqual(await request(socketPath, JSON.stringify({ command: "ping", args: [] })), {
    ok: false,
    error: {
      message: "Request must be a JSON object with string command and object args.",
    },
  });
  assert.deepEqual(await request(socketPath, JSON.stringify({ command: "missing", args: {} })), {
    ok: false,
    error: {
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
    error: { message: "boom" },
  });
  assert.deepEqual(reported, [thrown]);
});
