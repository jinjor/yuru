import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, test, vi } from "vitest";

// worktree を消す前のプロセス確認 (lsof) は、このテストでは走らせない。
vi.mock("../../../../src/main/services/worktrees/process-check.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  listLiveProcessesInWorktree: vi.fn(async () => []),
}));

const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-workspace-test-")));
const yuruHome = path.join(tempDir, "home");
const metadataPath = path.join(tempDir, "metadata.json");
process.env.YURU_METADATA_PATH = metadataPath;
process.env.YURU_HOME = yuruHome;

const { Agents } = await import("../../../../src/main/services/agents/agents.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { Workspace } = await import("../../../../src/main/services/workspace/workspace.ts");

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

let repoSequence = 0;
let repoPath = "";

function createHarness() {
  const errors = new Errors({ noticesChanged: () => {} });
  const repos = new Repos({ repoListChanged: async () => {} });
  const worktrees = new Worktrees(
    { notifyRepoListChanged: async () => {}, pullRequestChanged: () => {} },
    { repos, gitHub: new GitHub({ errors }), errors },
  );
  let changes = 0;
  const workspace = new Workspace(
    {
      workspaceChanged: async () => {
        changes += 1;
      },
    },
    { repos, worktrees, agents: new Agents({ errors }), errors },
  );
  return { workspace, worktrees, errors, getChanges: () => changes };
}

async function createTopic(workspace: InstanceType<typeof Workspace>, name: string) {
  const result = await workspace.createTopic("repo", name);
  assert.ok(result.ok);
  return result.data.topicId;
}

async function createWorktree(
  workspace: InstanceType<typeof Workspace>,
  topicId: string | null,
  branchName: string,
) {
  const result = await workspace.createWorktreeFromApi(topicId, repoPath, branchName);
  assert.ok(result.ok);
  return result.data.worktreePath;
}

beforeEach(() => {
  fs.rmSync(yuruHome, { recursive: true, force: true });
  repoPath = path.join(tempDir, `repo-${repoSequence++}`);
  fs.mkdirSync(repoPath);
  runGit(["init", "-q", "-b", "main"], repoPath);
  runGit(["commit", "--allow-empty", "-q", "-m", "init"], repoPath);
  fs.writeFileSync(metadataPath, JSON.stringify({ repos: [{ id: "repo", repoPath }] }));
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("createTopic は repo の先頭に topic を作り、空の名前を拒否する", async () => {
  const { workspace } = createHarness();
  const first = await createTopic(workspace, "First");
  const second = await createTopic(workspace, "  Second  ");

  assert.deepEqual(await workspace.createTopic("repo", "   "), {
    ok: false,
    error: { kind: "empty-name" },
  });
  assert.deepEqual(
    workspace.getWorkspaceState().topics.map(({ topicId, name }) => ({ topicId, name })),
    [
      { topicId: second, name: "Second" },
      { topicId: first, name: "First" },
    ],
  );
});

test("renameTopic は名前を変え、無くなった topic には topic-not-found を返す", async () => {
  const { workspace } = createHarness();
  const topicId = await createTopic(workspace, "Old");

  assert.deepEqual(await workspace.renameTopic(topicId, "New"), { ok: true, data: undefined });
  assert.equal(workspace.findTopic(topicId)?.name, "New");
  assert.deepEqual(await workspace.renameTopic("missing", "New"), {
    ok: false,
    error: { kind: "topic-not-found" },
  });
});

test("getWorkspaceState は登録が外れた repo の topic を出さない", async () => {
  const { workspace } = createHarness();
  await createTopic(workspace, "Topic");
  fs.writeFileSync(metadataPath, JSON.stringify({ repos: [] }));

  assert.deepEqual(workspace.getWorkspaceState().topics, []);
});

test("topic の端末から作った worktree は、その topic が作った worktree として main の後ろに並ぶ", async () => {
  const { workspace } = createHarness();
  const topicId = await createTopic(workspace, "Topic");

  const worktreePath = await createWorktree(workspace, topicId, "feature/a");

  assert.deepEqual(
    (await workspace.listTopicWorktrees(topicId)).map(({ label, worktreePath, createdByTopic }) => ({
      label,
      worktreePath,
      createdByTopic,
    })),
    [
      { label: "main", worktreePath: repoPath, createdByTopic: false },
      { label: "feature-a", worktreePath, createdByTopic: true },
    ],
  );
});

test("linkWorktree は repo の main を紐づけない", async () => {
  const { workspace } = createHarness();
  const topicId = await createTopic(workspace, "Topic");

  workspace.linkWorktree(topicId, repoPath, false);

  assert.deepEqual(workspace.findTopic(topicId)?.worktrees, []);
});

test("listTopicCloseTargets は topic が作り、ほかの topic が使っていない worktree を、未コミットの変更と一緒に返す", async () => {
  const { workspace } = createHarness();
  const topicId = await createTopic(workspace, "Topic");
  const otherTopicId = await createTopic(workspace, "Other");
  const own = await createWorktree(workspace, topicId, "own");
  const shared = await createWorktree(workspace, topicId, "shared");
  const borrowed = await createWorktree(workspace, null, "borrowed");
  workspace.linkWorktree(otherTopicId, shared, false);
  workspace.linkWorktree(topicId, borrowed, false);
  fs.writeFileSync(path.join(own, "dirty.txt"), "change");

  assert.deepEqual(
    (await workspace.listTopicCloseTargets(topicId)).map(({ label, dirty }) => ({ label, dirty })),
    [{ label: "own", dirty: true }],
  );
});

test("closeTopic は topic が作った worktree を未コミットの変更ごと消し、ほかの topic の紐づけも外す", async () => {
  const { workspace, worktrees } = createHarness();
  const topicId = await createTopic(workspace, "Topic");
  const otherTopicId = await createTopic(workspace, "Other");
  const own = await createWorktree(workspace, topicId, "own");
  const borrowed = await createWorktree(workspace, null, "borrowed");
  workspace.linkWorktree(topicId, borrowed, false);
  fs.writeFileSync(path.join(own, "dirty.txt"), "change");
  workspace.saveWorkspaceSelection({ kind: "topic", topicId });
  const stopped: string[] = [];
  const closed: string[] = [];
  workspace.addTopicCloseListener({
    stopProcesses: async (id) => {
      stopped.push(id);
    },
    onClosed: (id) => {
      closed.push(id);
    },
  });

  await workspace.closeTopic(topicId);

  assert.equal(fs.existsSync(own), false);
  assert.equal(fs.existsSync(borrowed), true);
  assert.deepEqual(stopped, [topicId]);
  assert.deepEqual(closed, [topicId]);
  assert.equal(workspace.findTopic(topicId), null);
  assert.deepEqual(workspace.getWorkspaceState().selection, {
    kind: "topic",
    topicId: otherTopicId,
  });
  assert.deepEqual(
    (await worktrees.listRepos())[0].taskWorktrees.map((worktree) => worktree.name),
    ["borrowed"],
  );
});

test("worktree を消すと、紐づけていたすべての topic から外す", async () => {
  const { workspace, worktrees } = createHarness();
  const topicId = await createTopic(workspace, "Topic");
  const otherTopicId = await createTopic(workspace, "Other");
  const worktreePath = await createWorktree(workspace, topicId, "removed");
  workspace.linkWorktree(otherTopicId, worktreePath, false);
  const [worktree] = (await workspace.listTopicWorktrees(topicId)).slice(1);

  await worktrees.executeRemoval(worktree.worktreeId, false);

  assert.deepEqual(workspace.findTopic(topicId)?.worktrees, []);
  assert.deepEqual(workspace.findTopic(otherTopicId)?.worktrees, []);
});

test("resolveTopicPath は topic の worktree からパスの行き先を決める", async () => {
  const { workspace } = createHarness();
  const topicId = await createTopic(workspace, "Topic");
  const worktreePath = await createWorktree(workspace, topicId, "fix");
  fs.writeFileSync(path.join(worktreePath, "only-in-fix.md"), "");
  const [, fix] = await workspace.listTopicWorktrees(topicId);

  assert.deepEqual(await workspace.resolveTopicPath(topicId, "only-in-fix.md"), {
    kind: "file",
    worktreeId: fix.worktreeId,
    path: "only-in-fix.md",
  });
});
