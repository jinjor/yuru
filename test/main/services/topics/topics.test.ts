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

const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-topics-test-")));
const yuruHome = path.join(tempDir, "home");
const metadataPath = path.join(tempDir, "metadata.json");
process.env.YURU_METADATA_PATH = metadataPath;
process.env.YURU_HOME = yuruHome;

const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Filesystem } = await import("../../../../src/main/services/filesystem/filesystem.ts");
const { WorktreeFiles } =
  await import("../../../../src/main/services/worktree-files/worktree-files.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { Topics } = await import("../../../../src/main/services/topics/topics.ts");
const { updateTopicsFile } = await import("../../../../src/main/services/topics/store.ts");
const { findStoredTopic, linkStoredWorktree } =
  await import("../../../../src/main/services/topics/topic-records.ts");

function linkStoredWorktreeToTopic(
  topicId: string,
  worktreePath: string,
  createdByTopic: boolean,
): void {
  updateTopicsFile((stored) => {
    const topic = findStoredTopic(stored, topicId);
    return topic ? linkStoredWorktree(topic, path.resolve(worktreePath), createdByTopic) : false;
  });
}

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
  const errors = new Errors({ onNoticesChanged: () => {} });
  const repos = new Repos({ onRepoListChanged: async () => {} });
  const worktrees = new Worktrees(
    { onRepoListChanged: async () => {}, onPullRequestChanged: () => {} },
    { repos, gitHub: new GitHub({ errors }), errors },
  );
  const filesystem = new Filesystem({ errors });
  const worktreeFiles = new WorktreeFiles({ worktrees, filesystem });
  let changes = 0;
  const topics = new Topics(
    {
      onTopicsChanged: async () => {
        changes += 1;
      },
    },
    { repos, worktrees, worktreeFiles, errors },
  );
  return { topics, worktrees, errors, getChanges: () => changes };
}

async function createTopic(topics: InstanceType<typeof Topics>, name: string) {
  const result = await topics.createTopic("repo", name);
  assert.ok(result.ok);
  return result.data.topicId;
}

async function createWorktree(
  topics: InstanceType<typeof Topics>,
  topicId: string | null,
  branchName: string,
) {
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", branchName.replace(/\//g, "-"));
  runGit(["worktree", "add", "-q", "-b", branchName, worktreePath], repoPath);
  if (topicId !== null) {
    await topics.linkCreatedWorktree(topicId, worktreePath);
  }
  return worktreePath;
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

test("createTopic は repo の末尾に topic を作り、空の名前を拒否する", async () => {
  const { topics } = createHarness();
  const first = await createTopic(topics, "First");
  const second = await createTopic(topics, "  Second  ");

  assert.deepEqual(await topics.createTopic("repo", "   "), {
    ok: false,
    error: { kind: "empty-name" },
  });
  assert.deepEqual(
    topics.getState().topics.map(({ topicId, name }) => ({ topicId, name })),
    [
      { topicId: first, name: "First" },
      { topicId: second, name: "Second" },
    ],
  );
});

test("renameTopic は名前を変え、無くなった topic には topic-not-found を返す", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Old");

  assert.deepEqual(await topics.renameTopic(topicId, "New"), { ok: true, data: undefined });
  assert.equal(topics.findTopic(topicId)?.name, "New");
  assert.deepEqual(await topics.renameTopic("missing", "New"), {
    ok: false,
    error: { kind: "topic-not-found" },
  });
});

test("getState は登録が外れた repo の topic を出さない", async () => {
  const { topics } = createHarness();
  await createTopic(topics, "Topic");
  fs.writeFileSync(metadataPath, JSON.stringify({ repos: [] }));

  assert.deepEqual(topics.getState().topics, []);
});

test("topic の端末から作った worktree は、その topic が作った worktree として main の後ろに並ぶ", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Topic");

  const worktreePath = await createWorktree(topics, topicId, "feature/a");

  assert.deepEqual(
    (await topics.listTopicWorktrees(topicId)).map(({ label, worktreePath, createdByTopic }) => ({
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

test("session の git が作った worktree は、登録された repo の worktree に読み替えて、その topic が作ったものとして紐づける", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Direct");
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", "direct");
  runGit(["worktree", "add", "-q", "-b", "direct", worktreePath], repoPath);
  // Git はシンボリックリンクをたどったパスを報告しうる。
  const linkDir = path.join(tempDir, `link-${repoSequence}`);
  fs.symlinkSync(repoPath, linkDir);

  const linked = await topics.linkCreatedWorktree(
    topicId,
    path.join(linkDir, ".yuru", "worktrees", "direct"),
  );

  assert.equal(linked, worktreePath);
  assert.deepEqual(topics.findTopic(topicId)?.worktrees, [{ worktreePath, createdByTopic: true }]);
});

test("登録された repo の worktree でないパスは紐づけない", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Direct");
  const plainDir = path.join(tempDir, `plain-${repoSequence}`);
  fs.mkdirSync(plainDir);

  assert.equal(await topics.linkCreatedWorktree(topicId, plainDir), null);
  assert.equal(await topics.linkCreatedWorktree(topicId, repoPath), null);
  assert.deepEqual(topics.findTopic(topicId)?.worktrees, []);
});

test("unlinkMissingWorktree は、消えた worktree の紐づけだけを外す", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Direct");
  const kept = await createWorktree(topics, topicId, "kept");
  const gone = await createWorktree(topics, topicId, "gone");
  runGit(["worktree", "remove", gone], repoPath);

  await topics.unlinkMissingWorktree(kept);
  await topics.unlinkMissingWorktree(gone);

  assert.deepEqual(topics.findTopic(topicId)?.worktrees, [
    { worktreePath: kept, createdByTopic: true },
  ]);
});

test("listTopicCloseTargets は topic が作り、ほかの topic が使っていない worktree を、未コミットの変更と一緒に返す", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Topic");
  const otherTopicId = await createTopic(topics, "Other");
  const own = await createWorktree(topics, topicId, "own");
  const shared = await createWorktree(topics, topicId, "shared");
  const borrowed = await createWorktree(topics, null, "borrowed");
  linkStoredWorktreeToTopic(otherTopicId, shared, false);
  linkStoredWorktreeToTopic(topicId, borrowed, false);
  fs.writeFileSync(path.join(own, "dirty.txt"), "change");

  assert.deepEqual(
    (await topics.listTopicCloseTargets(topicId)).map(({ label, dirty }) => ({ label, dirty })),
    [{ label: "own", dirty: true }],
  );
});

test("closeTopic は topic が作った worktree を未コミットの変更ごと消し、ほかの topic の紐づけも外す", async () => {
  const { topics, worktrees } = createHarness();
  const topicId = await createTopic(topics, "Topic");
  const otherTopicId = await createTopic(topics, "Other");
  const own = await createWorktree(topics, topicId, "own");
  const borrowed = await createWorktree(topics, null, "borrowed");
  linkStoredWorktreeToTopic(topicId, borrowed, false);
  fs.writeFileSync(path.join(own, "dirty.txt"), "change");
  topics.saveSelectedTopic(topicId);
  const stopped: string[] = [];
  const closed: string[] = [];
  topics.addTopicCloseListener({
    stopProcesses: async (id) => {
      stopped.push(id);
    },
    onClosed: (id) => {
      closed.push(id);
    },
  });

  await topics.closeTopic(topicId);

  assert.equal(fs.existsSync(own), false);
  assert.equal(fs.existsSync(borrowed), true);
  assert.deepEqual(stopped, [topicId]);
  assert.deepEqual(closed, [topicId]);
  assert.equal(topics.findTopic(topicId), null);
  assert.equal(topics.getState().selectedTopicId, null);
  assert.notEqual(topics.findTopic(otherTopicId), null);
  assert.deepEqual(
    (await worktrees.listRepos())[0].taskWorktrees.map((worktree) => worktree.name),
    ["borrowed"],
  );
});

test("saveSelectedTopic で選んだ topic を読み直せる", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Topic");

  topics.saveSelectedTopic(topicId);

  assert.equal(createHarness().topics.getState().selectedTopicId, topicId);
});

test("main カードを選んでいた旧形式の topics.json は、topic を残して未選択として読む", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Topic");
  const topicsPath = path.join(process.env.YURU_HOME!, "topics.json");
  const stored = JSON.parse(fs.readFileSync(topicsPath, "utf8"));
  fs.writeFileSync(
    topicsPath,
    JSON.stringify({ ...stored, selection: { kind: "main", repoId: "repo" } }),
  );

  const state = topics.getState();

  assert.equal(state.selectedTopicId, null);
  assert.deepEqual(
    state.topics.map((topic) => topic.topicId),
    [topicId],
  );
});

test("worktree を消すと、紐づけていたすべての topic から外す", async () => {
  const { topics, worktrees } = createHarness();
  const topicId = await createTopic(topics, "Topic");
  const otherTopicId = await createTopic(topics, "Other");
  const worktreePath = await createWorktree(topics, topicId, "removed");
  linkStoredWorktreeToTopic(otherTopicId, worktreePath, false);
  const [worktree] = (await topics.listTopicWorktrees(topicId)).slice(1);

  await worktrees.executeRemoval(worktree.worktreeId, false);

  assert.deepEqual(topics.findTopic(topicId)?.worktrees, []);
  assert.deepEqual(topics.findTopic(otherTopicId)?.worktrees, []);
});

test("resolvePathLink は topic の worktree からパスリンクの行き先を決める", async () => {
  const { topics } = createHarness();
  const topicId = await createTopic(topics, "Topic");
  const worktreePath = await createWorktree(topics, topicId, "fix");
  fs.writeFileSync(path.join(worktreePath, "only-in-fix.md"), "");
  const [, fix] = await topics.listTopicWorktrees(topicId);

  assert.deepEqual(await topics.resolvePathLink(topicId, "only-in-fix.md"), [
    {
      kind: "file",
      worktreeId: fix.worktreeId,
      path: "only-in-fix.md",
    },
  ]);
});
