import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, test } from "vitest";
import { AgentId } from "../../src/shared/agents.ts";
import { buildWorktreeId } from "../../src/main/services/worktrees/worktree-identity.ts";

const scriptPath = path.resolve("scripts/migrate-v1-data.mjs");
const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-migrate-v1-test-")));
const yuruHome = path.join(tempDir, "home");
process.env.YURU_HOME = yuruHome;

const { loadTopicsFile } = await import("../../src/main/services/topics/store.ts");
const { loadBookmarks } = await import("../../src/main/services/bookmarks/store.ts");

function runGit(args: string[], cwd: string): void {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Yuru Test",
    GIT_AUTHOR_EMAIL: "yuru@example.test",
    GIT_COMMITTER_NAME: "Yuru Test",
    GIT_COMMITTER_EMAIL: "yuru@example.test",
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  execFileSync("git", args, { cwd, stdio: "ignore", env });
}

function runMigration() {
  const env: NodeJS.ProcessEnv = { ...process.env, YURU_HOME: yuruHome };
  delete env.YURU_METADATA_PATH;
  const result = spawnSync(process.execPath, [scriptPath], { encoding: "utf8", env });
  return { status: result.status, output: result.stdout + result.stderr };
}

function writeJson(name: string, value: unknown): void {
  fs.writeFileSync(path.join(yuruHome, name), JSON.stringify(value));
}

let repoSequence = 0;
let repoPath = "";

function addWorktree(name: string): string {
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", name);
  runGit(["worktree", "add", "-q", "-b", name, worktreePath], repoPath);
  return worktreePath;
}

beforeEach(() => {
  fs.rmSync(yuruHome, { recursive: true, force: true });
  fs.mkdirSync(yuruHome, { recursive: true });
  repoPath = path.join(tempDir, `repo-${repoSequence++}`);
  fs.mkdirSync(repoPath);
  runGit(["init", "-q", "-b", "main"], repoPath);
  runGit(["commit", "--allow-empty", "-q", "-m", "init"], repoPath);
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("v1 の worktree ごとに、v1 のカードの並びで topic を作り、session とブックマークを移す", () => {
  const first = addWorktree("first");
  const second = addWorktree("second");
  const third = addWorktree("third");
  // v1 の記録が無い、git で直接作った worktree。
  const direct = addWorktree("direct");
  writeJson("metadata.json", {
    repos: [{ id: "repo", repoPath, worktreeOrder: [third, path.join(repoPath, "gone")] }],
    taskWorktrees: [
      {
        repoId: "repo",
        worktreePath: first,
        primarySessions: [...AgentId.enum, "kimi"].map((provider) => ({
          provider,
          agentSessionId: `${provider}-session`,
          cwd: repoPath,
        })),
      },
      {
        repoId: "repo",
        worktreePath: second,
        primarySessions: [{ provider: "claude", agentSessionId: "old-session" }],
      },
    ],
  });
  writeJson("bookmarks.json", {
    worktrees: {
      [first]: [
        { url: "https://example.com/a", title: "A" },
        { url: "file:///images/1.png", title: "Image", kind: "image" },
      ],
      [repoPath]: [{ url: "https://example.com/main", title: "Main" }],
      [path.join(repoPath, "gone")]: [{ url: "https://example.com/gone", title: "Gone" }],
    },
  });

  const { status, output } = runMigration();

  assert.equal(status, 0, output);
  assert.match(output, /Skipped 1 sessions of agents Yuru no longer supports: kimi\./);
  // v2 が読める形で書けている。
  const { topics } = loadTopicsFile();
  assert.deepEqual(
    topics.map((topic) => topic.name),
    ["third", "first", "second", "direct"],
  );
  for (const [topic, worktreePath] of topics.map(
    (t, i) => [t, [third, first, second, direct][i]] as const,
  )) {
    assert.equal(topic.repoId, "repo");
    assert.deepEqual(topic.worktrees, [{ worktreePath, createdByTopic: true }]);
    assert.equal(topic.selectedWorktreeId, buildWorktreeId("repo", worktreePath));
  }
  const [, firstTopic, secondTopic, directTopic] = topics;
  assert.deepEqual(
    firstTopic.sessions.map(({ provider, agentSessionId, cwd }) => ({
      provider,
      agentSessionId,
      cwd,
    })),
    AgentId.enum.map((provider) => ({
      provider,
      agentSessionId: `${provider}-session`,
      cwd: repoPath,
    })),
  );
  // cwd を記録しなかった頃の v1 の session は、repo のルートで作られていた。
  assert.equal(secondTopic.sessions[0].cwd, repoPath);
  assert.deepEqual(directTopic.sessions, []);
  assert.deepEqual(loadBookmarks(firstTopic.id), [
    { url: "https://example.com/a", title: "A" },
    { url: "file:///images/1.png", title: "Image", kind: "image" },
  ]);
  assert.deepEqual(
    topics.flatMap((topic) => loadBookmarks(topic.id)).map(({ title }) => title),
    ["A", "Image"],
  );
});

test("topic がすでにある topics.json には書かず、v1 のファイルも書き換えない", () => {
  const worktreePath = addWorktree("task");
  const metadata = {
    repos: [{ id: "repo", repoPath }],
    taskWorktrees: [{ repoId: "repo", worktreePath, primarySessions: [] }],
  };
  writeJson("metadata.json", metadata);
  writeJson("topics.json", { topics: [], selection: { kind: "main", repoId: "repo" } });

  assert.equal(runMigration().status, 0);
  const migrated = fs.readFileSync(path.join(yuruHome, "topics.json"), "utf8");
  const second = runMigration();

  assert.equal(second.status, 1);
  assert.match(second.output, /already has topics\. Nothing was changed\./);
  assert.equal(fs.readFileSync(path.join(yuruHome, "topics.json"), "utf8"), migrated);
  assert.deepEqual(loadTopicsFile().selection, { kind: "main", repoId: "repo" });
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(yuruHome, "metadata.json"), "utf8")),
    metadata,
  );
});
