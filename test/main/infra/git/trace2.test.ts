import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, test } from "vitest";

import { watchWorktreeAdds } from "../../../../src/main/infra/git/trace2.ts";

const execFileAsync = promisify(execFile);
const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-trace2-test-")));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Yuru Test",
    GIT_AUTHOR_EMAIL: "yuru@example.test",
    GIT_COMMITTER_NAME: "Yuru Test",
    GIT_COMMITTER_EMAIL: "yuru@example.test",
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_TRACE2_EVENT;
  return { ...env, ...extra };
}

async function git(args: string[], cwd: string, extra: Record<string, string> = {}) {
  return execFileAsync("git", args, { cwd, env: gitEnv(extra) });
}

async function createCommittedRepo(name: string): Promise<string> {
  const repoPath = path.join(tempDir, name);
  fs.mkdirSync(repoPath);
  await git(["init", "-q", "-b", "main"], repoPath);
  fs.writeFileSync(path.join(repoPath, "README.md"), "hello\n");
  await git(["add", "."], repoPath);
  await git(["commit", "-q", "-m", "init"], repoPath);
  return repoPath;
}

// 見張りを立て、届いた知らせを順に記録する。
async function watch() {
  const events: string[] = [];
  const errors: unknown[] = [];
  let finished: (() => void) | null = null;
  const watcher = await watchWorktreeAdds({
    onCheckoutStarted: (worktreePath) => {
      events.push(`started ${worktreePath}`);
    },
    onAddFinished: (worktreePath) => {
      events.push(`finished ${worktreePath}`);
      finished?.();
    },
    onError: (error) => {
      errors.push(error);
    },
  });
  const nextFinish = () =>
    new Promise<void>((resolve) => {
      finished = resolve;
    });
  return { watcher, events, errors, nextFinish };
}

test("git worktree add が作る worktree を、checkout の開始と終わりで知らせる", async () => {
  const repoPath = await createCommittedRepo("add");
  const { watcher, events, errors, nextFinish } = await watch();
  try {
    const finished = nextFinish();
    // -C と相対パスで作っても、作った worktree の絶対パスが届く。
    await git(
      ["-C", repoPath, "worktree", "add", "-q", "-b", "feature", "../add-feature"],
      tempDir,
      {
        GIT_TRACE2_EVENT: watcher.endpoint,
      },
    );
    await finished;

    const worktreePath = path.join(tempDir, "add-feature");
    assert.deepEqual(events, [`started ${worktreePath}`, `finished ${worktreePath}`]);
    assert.deepEqual(errors, []);
  } finally {
    watcher.stop();
  }
});

test("worktree を作らない git のコマンドは知らせない", async () => {
  const repoPath = await createCommittedRepo("other-commands");
  const { watcher, events, errors } = await watch();
  try {
    const env = { GIT_TRACE2_EVENT: watcher.endpoint };
    await git(["status"], repoPath, env);
    await git(["worktree", "list"], repoPath, env);
    // 作れなかった add も知らせない。
    await assert.rejects(git(["worktree", "add", "-q", repoPath], repoPath, env));

    assert.deepEqual(events, []);
    assert.deepEqual(errors, []);
  } finally {
    watcher.stop();
  }
});

test("JSON でない行は、中身を残さずにエラーとして知らせる", async () => {
  const { watcher, errors } = await watch();
  try {
    const socketPath = watcher.endpoint.replace(/^af_unix:stream:/, "");
    await new Promise<void>((resolve, reject) => {
      const connection = net.createConnection(socketPath, () => {
        connection.end("token=secret\n", resolve);
      });
      connection.on("error", reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.equal(errors.length, 1);
    assert.doesNotMatch(String(errors[0]), /secret/);
  } finally {
    watcher.stop();
  }
});

test("ソケットは macOS の Unix ソケット長上限を超えないよう /tmp 直下に作り、自分だけが読み書きでき、止めると消える", async () => {
  const { watcher } = await watch();
  const socketPath = watcher.endpoint.replace(/^af_unix:stream:/, "");
  assert.equal(path.dirname(socketPath), "/tmp");
  assert.ok(Buffer.byteLength(socketPath) < 104);
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);

  watcher.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(fs.existsSync(socketPath), false);
});
