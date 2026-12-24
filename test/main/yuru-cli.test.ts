import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import { startApiServer } from "../../src/main/api/server.ts";
import { archiveApp, createApp, signApp } from "./yuru-app-fixture.ts";

const cliPath = path.resolve("scripts/yuru-cli/index.mjs");

function read(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    env: cleanGitEnv(process.env),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function cleanGitEnv<T extends NodeJS.ProcessEnv>(env: T): T {
  const next = { ...env };
  delete next.GIT_DIR;
  delete next.GIT_WORK_TREE;
  return next;
}

function writeExecutable(filePath: string, contents: string): void {
  fs.writeFileSync(filePath, contents);
  fs.chmodSync(filePath, 0o755);
}

const LATEST_COMMIT = "0123456789abcdef0123456789abcdef01234567";

interface LatestFixtureOptions {
  // main の先頭の commit の Release があるか。
  released?: boolean;
  // Release の app の中身を、署名した後に書き換えるか。
  tampered?: boolean;
  psRunningCalls?: number;
}

function createLatestFixture(
  t: TestContext,
  { released = true, tampered = false, psRunningCalls = 0 }: LatestFixtureOptions = {},
) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-cli-latest-"));
  t.onTestFinished(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const binDir = path.join(tempDir, "bin");
  const appsDir = path.join(tempDir, "Applications");
  const yuruHome = path.join(tempDir, ".yuru");
  const commandLogPath = path.join(tempDir, "commands.log");
  const archivePath = path.join(tempDir, "release.zip");
  fs.mkdirSync(binDir);
  createApp(path.join(appsDir, "Yuru.app"), "old");

  const releasedAppPath = path.join(tempDir, "release", "Yuru.app");
  createApp(releasedAppPath, "new");
  signApp(releasedAppPath);
  if (tampered) {
    fs.writeFileSync(path.join(releasedAppPath, "Contents/Resources/app/version"), "tampered");
  }
  archiveApp(releasedAppPath, archivePath);

  writeExecutable(
    path.join(binDir, "git"),
    `#!/bin/sh
printf '${LATEST_COMMIT}\\trefs/heads/main\\n'
`,
  );
  // 本物と同じく --output に書き、--write-out の HTTP ステータスを標準出力に出す。
  writeExecutable(
    path.join(binDir, "curl"),
    `#!/bin/sh
for last; do :; done
printf 'curl %s\\n' "$last" >> "$YURU_COMMAND_LOG"
if [ "$YURU_RELEASED" = "false" ]; then
  printf 404
  exit 22
fi
while [ "$1" != "--output" ]; do shift; done
cp "$YURU_RELEASE_ARCHIVE" "$2"
printf 200
`,
  );
  // 起動中の Yuru.app を、最初の psRunningCalls 回だけ見せる。--replace-app の
  // 「終了を待ってから差し替える」を、待ち時間ではなく呼び出し回数で確かめるため。
  writeExecutable(
    path.join(binDir, "ps"),
    `#!/bin/sh
count=$(cat "$YURU_PS_COUNT_FILE" 2>/dev/null || echo 0)
count=$((count + 1))
printf '%s' "$count" > "$YURU_PS_COUNT_FILE"
if [ "$count" -le "$YURU_PS_RUNNING_CALLS" ]; then
  printf '123 %s/Yuru.app/Contents/MacOS/Yuru\\n' "$YURU_APPLICATIONS_DIR"
fi
`,
  );
  writeExecutable(
    path.join(binDir, "open"),
    `#!/bin/sh
printf 'open %s\\n' "$*" >> "$YURU_COMMAND_LOG"
`,
  );

  return {
    appsDir,
    launcherPath: path.join(yuruHome, "bin", "yuru"),
    psCountPath: path.join(tempDir, "ps-count"),
    installedVersion: () =>
      fs.readFileSync(path.join(appsDir, "Yuru.app/Contents/Resources/app/version"), "utf8"),
    loggedCommands: (prefix: string) =>
      fs.existsSync(commandLogPath)
        ? fs
            .readFileSync(commandLogPath, "utf8")
            .trim()
            .split("\n")
            .filter((line) => line.startsWith(prefix))
        : [],
    env: cleanGitEnv({
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      YURU_APPLICATIONS_DIR: appsDir,
      YURU_COMMAND_LOG: commandLogPath,
      YURU_HOME: yuruHome,
      YURU_PS_COUNT_FILE: path.join(tempDir, "ps-count"),
      YURU_PS_RUNNING_CALLS: String(psRunningCalls),
      YURU_RELEASED: String(released),
      YURU_RELEASE_ARCHIVE: archivePath,
    }),
  };
}

// execFileSync が失敗したときに投げるエラーの、終了コードと標準エラー出力。
function execFailure(error: unknown): { status: unknown; stderr: unknown } {
  assert.ok(error instanceof Error && "status" in error && "stderr" in error);
  return { status: error.status, stderr: error.stderr };
}

function runLatest(env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync(process.execPath, [cliPath, "latest", ...args], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

test("yuru add registers the specified Git repository once", (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-cli-"));
  t.onTestFinished(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const repoDir = path.join(tempDir, "repo");
  const nestedDir = path.join(repoDir, "src");
  const yuruHome = path.join(tempDir, "home");
  fs.mkdirSync(nestedDir, { recursive: true });
  execFileSync("git", ["init"], {
    cwd: repoDir,
    env: cleanGitEnv(process.env),
    stdio: "ignore",
  });

  const env = {
    ...process.env,
    GIT_DIR: "/nonexistent-yuru-test-git-dir",
    YURU_HOME: yuruHome,
  };
  const firstOutput = execFileSync(process.execPath, [cliPath, "add", "repo/src"], {
    cwd: tempDir,
    env,
    encoding: "utf8",
  });
  const secondOutput = execFileSync(process.execPath, [cliPath, "add", "."], {
    cwd: repoDir,
    env,
    encoding: "utf8",
  });

  const metadataPath = path.join(yuruHome, "metadata.json");
  const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  const repoRoot = read("git", ["rev-parse", "--show-toplevel"], repoDir);

  assert.match(firstOutput, /^Added: /);
  assert.match(secondOutput, /^Already added: /);
  assert.equal(metadata.repos.length, 1);
  assert.equal(metadata.repos[0].repoPath, repoRoot);
  assert.equal(typeof metadata.repos[0].id, "string");
});

test("yuru add keeps the worktree order of already registered repositories", (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-cli-order-"));
  t.onTestFinished(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const repoDir = path.join(tempDir, "repo");
  const yuruHome = path.join(tempDir, "home");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(yuruHome, { recursive: true });
  execFileSync("git", ["init"], {
    cwd: repoDir,
    env: cleanGitEnv(process.env),
    stdio: "ignore",
  });
  const metadataPath = path.join(yuruHome, "metadata.json");
  fs.writeFileSync(
    metadataPath,
    `${JSON.stringify(
      {
        repos: [
          { id: "repo-1", repoPath: "/tmp/other-repo", worktreeOrder: ["/tmp/wt-b", "/tmp/wt-a"] },
        ],
        taskWorktrees: [],
      },
      null,
      2,
    )}\n`,
  );

  execFileSync(process.execPath, [cliPath, "add", "."], {
    cwd: repoDir,
    env: {
      ...process.env,
      GIT_DIR: "/nonexistent-yuru-test-git-dir",
      YURU_HOME: yuruHome,
    },
    encoding: "utf8",
  });

  const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
  assert.deepEqual(metadata.repos[0], {
    id: "repo-1",
    repoPath: "/tmp/other-repo",
    worktreeOrder: ["/tmp/wt-b", "/tmp/wt-a"],
  });
  assert.equal(metadata.repos.length, 2);
});

test("yuru add requires a directory argument", () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, [cliPath, "add"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    (error) => {
      assert.equal(execFailure(error).status, 1);
      assert.equal(execFailure(error).stderr, "Usage: yuru add <directory>\n");
      return true;
    },
  );
});

test("yuru ping は Yuru API の pong を表示する", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-cli-ping-"));
  const socketPath = path.join(tempDir, "api.sock");
  const server = await startApiServer({ socketPath });
  t.onTestFinished(async () => {
    await server.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const result = await runCli(["ping"], {
    ...process.env,
    YURU_API_SOCKET: socketPath,
  });

  assert.deepEqual(result, {
    code: 0,
    stdout: "pong\n",
    stderr: "",
  });
});

test("yuru ping は Yuru terminal 外では実行しない", async () => {
  const env = { ...process.env };
  delete env.YURU_API_SOCKET;

  const result = await runCli(["ping"], env);

  assert.deepEqual(result, {
    code: 1,
    stdout: "",
    stderr: "Yuru API is unavailable. Run this command inside a Yuru terminal.\n",
  });
});

// Yuru の端末の中で走らせても、親の端末の値が混ざらない env。
function cleanYuruEnv(overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.YURU_TOPIC_ID;
  delete env.YURU_REPO_PATH;
  delete env.YURU_WORKTREE_PATH;
  return { ...env, ...overrides };
}

async function startSessionApi(t: TestContext, requests: unknown[], topicId: string) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-cli-session-create-"));
  const socketPath = path.join(tempDir, "api.sock");
  const server = await startApiServer({
    socketPath,
    handleRequest(request) {
      requests.push(request);
      const provider = (request.args as { provider: string }).provider;
      return { ok: true, data: { topicId, provider } };
    },
  });
  t.onTestFinished(async () => {
    await server.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  return socketPath;
}

test("yuru session create は端末の topic と repo、worktree、provider、model、prompt を渡す", async (t) => {
  const requests: unknown[] = [];
  const socketPath = await startSessionApi(t, requests, "topic-1");

  const result = await runCli(
    [
      "session",
      "create",
      "--worktree",
      "/repo/.yuru/worktrees/child-task",
      "--provider",
      "claude",
      "--model",
      "claude-sonnet-5",
      "--prompt",
      "Implement step 3.\nKeep the change focused.",
    ],
    cleanYuruEnv({
      YURU_API_SOCKET: socketPath,
      YURU_TOPIC_ID: "topic-1",
      YURU_REPO_PATH: "/repo",
    }),
  );

  assert.deepEqual(result, {
    code: 0,
    stdout: "Created claude session in topic topic-1\n",
    stderr: "",
  });
  assert.deepEqual(requests, [
    {
      command: "session.create",
      args: {
        topicId: "topic-1",
        repoPath: "/repo",
        worktreePath: "/repo/.yuru/worktrees/child-task",
        provider: "claude",
        model: "claude-sonnet-5",
        prompt: "Implement step 3.\nKeep the change focused.",
      },
    },
  ]);
});

test("yuru session create は topic の外の端末からなら repo だけを渡す", async (t) => {
  const requests: unknown[] = [];
  const socketPath = await startSessionApi(t, requests, "new-topic");

  const result = await runCli(
    ["session", "create", "--provider", "codex"],
    cleanYuruEnv({ YURU_API_SOCKET: socketPath, YURU_REPO_PATH: "/repo" }),
  );

  assert.deepEqual(result, {
    code: 0,
    stdout: "Created codex session in topic new-topic\n",
    stderr: "",
  });
  assert.deepEqual(requests, [
    { command: "session.create", args: { repoPath: "/repo", provider: "codex" } },
  ]);
});

test("yuru session create は topic も repo も worktree も無ければ明示指定を求める", async () => {
  const result = await runCli(
    ["session", "create", "--provider", "codex"],
    cleanYuruEnv({ YURU_API_SOCKET: "/unused/api.sock" }),
  );

  assert.deepEqual(result, {
    code: 1,
    stdout: "",
    stderr: "No session target is available. Pass --worktree <absolute-worktree-path>.\n",
  });
});

test("yuru session create --new-topic は topic の端末からでも topicId を送らず topicName を渡す", async (t) => {
  const requests: unknown[] = [];
  const socketPath = await startSessionApi(t, requests, "new-topic");

  const result = await runCli(
    [
      "session",
      "create",
      "--provider",
      "claude",
      "--new-topic",
      "Follow-up task",
      "--prompt",
      "Check the edge case.",
    ],
    cleanYuruEnv({
      YURU_API_SOCKET: socketPath,
      YURU_TOPIC_ID: "topic-1",
      YURU_REPO_PATH: "/repo",
    }),
  );

  assert.deepEqual(result, {
    code: 0,
    stdout: "Created claude session in topic new-topic\n",
    stderr: "",
  });
  assert.deepEqual(requests, [
    {
      command: "session.create",
      args: {
        topicName: "Follow-up task",
        repoPath: "/repo",
        provider: "claude",
        prompt: "Check the edge case.",
      },
    },
  ]);
});

test("yuru session create --new-topic は空や空白だけの名前を拒否する", async () => {
  const result = await runCli(
    ["session", "create", "--provider", "codex", "--new-topic", "   "],
    cleanYuruEnv({ YURU_API_SOCKET: "/unused/api.sock", YURU_REPO_PATH: "/repo" }),
  );

  assert.deepEqual(result, {
    code: 1,
    stdout: "",
    stderr:
      "Usage: yuru session create --provider <claude|codex|devin|antigravity> [--new-topic <name>] [--worktree <absolute-worktree-path>] [--model <model>] [--prompt <text>]\n",
  });
});

test("yuru session create は Yuru terminal 外では実行しない", async () => {
  const env = cleanYuruEnv({});
  delete env.YURU_API_SOCKET;

  const result = await runCli(["session", "create", "--provider", "codex"], env);

  assert.deepEqual(result, {
    code: 1,
    stdout: "",
    stderr: "Yuru API is unavailable. Run this command inside a Yuru terminal.\n",
  });
});

const macOnly = { skip: process.platform !== "darwin" || process.arch !== "arm64" };

test(
  "yuru latest は main の先頭のビルドを取得し、app と yuru コマンドを差し替える",
  macOnly,
  (t) => {
    const { appsDir, env, installedVersion, launcherPath, loggedCommands } = createLatestFixture(t);

    runLatest(env);

    assert.deepEqual(loggedCommands("curl "), [
      `curl https://github.com/jinjor/yuru/releases/download/build-${LATEST_COMMIT}/Yuru-darwin-arm64.zip`,
    ]);
    assert.equal(installedVersion(), "new");
    assert.equal(fs.readFileSync(launcherPath, "utf8"), "new launcher\n");
    assert.equal(fs.statSync(launcherPath).mode & 0o777, 0o755);
    // ダウンロードしたものも、差し替え前の app も残さない。
    assert.deepEqual(fs.readdirSync(appsDir), ["Yuru.app"]);
    assert.deepEqual(loggedCommands("open "), []);
  },
);

test("yuru latest は Yuru が起動していれば何もしない", macOnly, (t) => {
  const { env, installedVersion, loggedCommands } = createLatestFixture(t, { psRunningCalls: 1 });

  assert.throws(
    () => runLatest(env),
    (error) => /Yuru\.app is running/.test(String(execFailure(error).stderr)),
  );

  assert.equal(installedVersion(), "old");
  assert.deepEqual(loggedCommands("curl "), []);
});

test("yuru latest は main の先頭がまだビルドされていなければ、それを伝えて止まる", macOnly, (t) => {
  const { appsDir, env, installedVersion } = createLatestFixture(t, { released: false });

  assert.throws(
    () => runLatest(env),
    (error) => /Yuru 01234567 has not been built yet/.test(String(execFailure(error).stderr)),
  );

  assert.equal(installedVersion(), "old");
  assert.deepEqual(fs.readdirSync(appsDir), ["Yuru.app"]);
});

test("yuru latest は署名の検証に通らない app を入れない", macOnly, (t) => {
  const { appsDir, env, installedVersion } = createLatestFixture(t, { tampered: true });

  assert.throws(
    () => runLatest(env),
    (error) => execFailure(error).status === 1,
  );

  assert.equal(installedVersion(), "old");
  assert.deepEqual(fs.readdirSync(appsDir), ["Yuru.app"]);
});

test("画面からの更新は、前半でダウンロードだけ行い、後半で終了を待って差し替える", macOnly, (t) => {
  const { appsDir, env, installedVersion, loggedCommands, psCountPath } = createLatestFixture(t, {
    psRunningCalls: 2,
  });

  runLatest(env, "--download");
  assert.equal(installedVersion(), "old");
  assert.deepEqual(loggedCommands("open "), []);

  runLatest(env, "--replace-app");
  // 起動中に見えている間は待ち、消えてから差し替える。
  assert.equal(fs.readFileSync(psCountPath, "utf8"), "3");
  assert.equal(installedVersion(), "new");
  assert.equal(loggedCommands("curl ").length, 1);
  assert.deepEqual(loggedCommands("open "), [`open -na ${path.join(appsDir, "Yuru.app")}`]);
});

test("yuru latest --replace-app は差し替えに失敗しても Yuru を起動し直す", macOnly, (t) => {
  // 前半を走らせていないので、差し替える app がない。
  const { appsDir, env, installedVersion, loggedCommands } = createLatestFixture(t);

  assert.throws(
    () => runLatest(env, "--replace-app"),
    (error) => execFailure(error).status === 1,
  );

  assert.equal(installedVersion(), "old");
  assert.deepEqual(loggedCommands("open "), [`open -na ${path.join(appsDir, "Yuru.app")}`]);
});
