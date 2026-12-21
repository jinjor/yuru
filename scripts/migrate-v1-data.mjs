#!/usr/bin/env node

// v1 の Yuru の記録から、v2 の topic とブックマークを作る。v2 に更新した後に 1 回だけ実行し、
// Yuru を再起動する。
//
//   node ~/.yuru/repo/scripts/migrate-v1-data.mjs
//
// 書くのは v2 のファイル (topics.json・topic-bookmarks.json) だけで、v1 のファイル
// (metadata.json・bookmarks.json) は書き換えない。topic がすでにある topics.json には書かない。
//
// - v1 で worktree のカードだったものを、それぞれ 1 つの topic にする。v1 は Git にあるすべての
//   task worktree をカードにしていたので、v1 の記録が無い worktree (git で直接作ったもの) も含める。
// - topic の名前は worktree のディレクトリ名。worktree はその topic が作ったものとして紐づけ
//   (topic を閉じると消せる)、topic を開いたときに選ばれているようにする。
// - 並びは v1 のカードの並び (ユーザーが並び替えた順、それ以外は作成順で後ろ)。
// - v1 の session はその topic の session に、worktree のブックマークはその topic のブックマークに
//   する。v2 が扱えない agent の session と、repo の main・もう無い worktree のブックマークは移さない。

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { errorMessage, fail, withoutGitDir } from "./yuru-cli/utils.mjs";

const yuruHome = process.env.YURU_HOME ?? path.join(os.homedir(), ".yuru");
const metadataPath = process.env.YURU_METADATA_PATH ?? path.join(yuruHome, "metadata.json");
const v1BookmarksPath = path.join(yuruHome, "bookmarks.json");
const topicsPath = path.join(yuruHome, "topics.json");
const topicBookmarksPath = path.join(yuruHome, "topic-bookmarks.json");

// v2 が扱える agent (src/shared/agents.ts の AGENT_IDS)。
const AGENT_IDS = new Set(["claude", "codex", "devin", "antigravity"]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 無ければ null。
function readJson(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return JSON.parse(text);
}

// 書いている最中のファイルを Yuru が読まないよう、同じディレクトリに書いてから差し替える。
function writeJson(filePath, value) {
  const writingPath = `${filePath}.${process.pid}.writing`;
  fs.writeFileSync(writingPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(writingPath, filePath);
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: withoutGitDir(process.env) });
}

function loadV1Metadata() {
  const metadata = readJson(metadataPath);
  if (metadata === null) {
    fail(`Yuru metadata (${metadataPath}) does not exist. There is nothing to migrate.`);
  }
  if (!isObject(metadata) || !Array.isArray(metadata.repos)) {
    throw new Error(`${metadataPath} is not a Yuru metadata file.`);
  }
  const repos = metadata.repos.map((repo) => {
    if (!isObject(repo) || typeof repo.id !== "string" || typeof repo.repoPath !== "string") {
      throw new Error("Yuru metadata repo entries must have string id and repoPath.");
    }
    const order = repo.worktreeOrder ?? [];
    if (!Array.isArray(order) || order.some((worktreePath) => typeof worktreePath !== "string")) {
      throw new Error("Yuru metadata worktreeOrder must be an array of strings.");
    }
    return {
      id: repo.id,
      repoPath: path.resolve(repo.repoPath),
      worktreeOrder: order.map((p) => path.resolve(p)),
    };
  });
  const taskWorktrees = metadata.taskWorktrees ?? [];
  if (!Array.isArray(taskWorktrees)) {
    throw new Error("Yuru metadata taskWorktrees must be an array.");
  }
  const sessionsByWorktreePath = new Map(
    taskWorktrees.map((record) => {
      if (!isObject(record) || typeof record.worktreePath !== "string") {
        throw new Error("Yuru metadata taskWorktrees entries must have a string worktreePath.");
      }
      const sessions = record.primarySessions ?? [];
      if (!Array.isArray(sessions)) {
        throw new Error("Yuru metadata primarySessions must be an array.");
      }
      return [path.resolve(record.worktreePath), sessions];
    }),
  );
  return { repos, sessionsByWorktreePath };
}

// `git worktree list --porcelain -z` の形式 (git-worktree(1)): 属性は NUL で終わり、worktree の
// 区切りは空の属性。最初が main worktree。ディレクトリが消えた (prunable) worktree は除く。
function listTaskWorktreePaths(repoPath) {
  const records = [];
  let record = {};
  for (const field of git(["worktree", "list", "--porcelain", "-z"], repoPath).split("\0")) {
    if (field === "") {
      if (record.path !== undefined) {
        records.push(record);
      }
      record = {};
      continue;
    }
    const separator = field.indexOf(" ");
    const label = separator === -1 ? field : field.slice(0, separator);
    if (label === "worktree") {
      record.path = field.slice(separator + 1);
    } else if (label === "prunable" || label === "bare") {
      record.skip = true;
    }
  }
  return records
    .slice(1)
    .filter((entry) => !entry.skip)
    .map((entry) => path.resolve(entry.path));
}

// v2 と同じく、Git が worktree ごとに持つ管理ディレクトリの作成日時を、worktree の作成日時とする。
function createdAt(worktreePath) {
  const gitDir = git(["rev-parse", "--absolute-git-dir"], worktreePath).trim();
  return fs.statSync(gitDir).birthtimeMs;
}

// v1 のカードの並び: worktreeOrder にある worktree はその順、無い worktree は作成順で後ろ。
function sortLikeV1(worktreePaths, worktreeOrder) {
  const rank = new Map(worktreeOrder.map((worktreePath, index) => [worktreePath, index]));
  return worktreePaths
    .map((worktreePath) => ({
      worktreePath,
      rank: rank.get(worktreePath) ?? worktreeOrder.length,
      createdAt: createdAt(worktreePath),
    }))
    .sort((a, b) => a.rank - b.rank || a.createdAt - b.createdAt)
    .map(({ worktreePath }) => worktreePath);
}

function toTopicSessions(v1Sessions, repoPath, skipped) {
  return v1Sessions.flatMap((session) => {
    if (
      !isObject(session) ||
      typeof session.provider !== "string" ||
      typeof session.agentSessionId !== "string"
    ) {
      throw new Error(
        "Yuru metadata primarySessions must have string provider and agentSessionId.",
      );
    }
    if (!AGENT_IDS.has(session.provider)) {
      skipped.push(session.provider);
      return [];
    }
    return [
      {
        sessionId: crypto.randomUUID(),
        provider: session.provider,
        agentSessionId: session.agentSessionId,
        // v1 は cwd を記録しなかった頃の session を repo のルートで作っていた。
        cwd: typeof session.cwd === "string" ? session.cwd : repoPath,
      },
    ];
  });
}

function loadV1Bookmarks() {
  const value = readJson(v1BookmarksPath);
  if (value === null) {
    return new Map();
  }
  if (!isObject(value) || !isObject(value.worktrees)) {
    throw new Error(`${v1BookmarksPath} must contain a worktrees object.`);
  }
  return new Map(
    Object.entries(value.worktrees).map(([worktreePath, bookmarks]) => {
      if (!Array.isArray(bookmarks) || !bookmarks.every(isV1Bookmark)) {
        throw new Error(`${v1BookmarksPath} must contain URL and title strings.`);
      }
      return [path.resolve(worktreePath), bookmarks];
    }),
  );
}

// v1 のブックマーク: リンクか、貼り付けた画像 (kind: "image")。v2 も同じ形で持つ。
function isV1Bookmark(bookmark) {
  return (
    isObject(bookmark) &&
    typeof bookmark.url === "string" &&
    typeof bookmark.title === "string" &&
    (bookmark.kind === undefined || bookmark.kind === "image")
  );
}

function main() {
  const existingTopics = readJson(topicsPath);
  if (existingTopics !== null && existingTopics.topics?.length > 0) {
    fail(`${topicsPath} already has topics. Nothing was changed.`);
  }
  const { repos, sessionsByWorktreePath } = loadV1Metadata();

  const topics = [];
  const skippedProviders = [];
  for (const repo of repos) {
    if (!fs.existsSync(repo.repoPath)) {
      console.warn(`Skipped ${repo.repoPath}: it no longer exists.`);
      continue;
    }
    for (const worktreePath of sortLikeV1(
      listTaskWorktreePaths(repo.repoPath),
      repo.worktreeOrder,
    )) {
      topics.push({
        id: crypto.randomUUID(),
        repoId: repo.id,
        name: path.basename(worktreePath),
        sessions: toTopicSessions(
          sessionsByWorktreePath.get(worktreePath) ?? [],
          repo.repoPath,
          skippedProviders,
        ),
        worktrees: [{ worktreePath, createdByTopic: true }],
        // v2 の worktree ID (src/main/services/worktrees/worktree-identity.ts の toWorktreeId)。
        selectedWorktreeId: `worktree:${repo.id}:${worktreePath}`,
      });
    }
  }

  const v1Bookmarks = loadV1Bookmarks();
  const topicBookmarks = readJson(topicBookmarksPath) ?? { topics: {} };
  if (!isObject(topicBookmarks) || !isObject(topicBookmarks.topics)) {
    throw new Error(`${topicBookmarksPath} must contain a topics object.`);
  }
  let bookmarkCount = 0;
  for (const topic of topics) {
    const bookmarks = v1Bookmarks.get(topic.worktrees[0].worktreePath);
    if (bookmarks !== undefined && bookmarks.length > 0) {
      topicBookmarks.topics[topic.id] = bookmarks;
      bookmarkCount += bookmarks.length;
    }
  }

  fs.mkdirSync(yuruHome, { recursive: true });
  writeJson(topicsPath, { topics, selection: existingTopics?.selection ?? null });
  if (bookmarkCount > 0) {
    writeJson(topicBookmarksPath, topicBookmarks);
  }
  const sessionCount = topics.reduce((count, topic) => count + topic.sessions.length, 0);
  console.log(
    `Created ${topics.length} topics with ${sessionCount} sessions and ${bookmarkCount} bookmarks.`,
  );
  if (skippedProviders.length > 0) {
    console.log(
      `Skipped ${skippedProviders.length} sessions of agents Yuru no longer supports: ${[...new Set(skippedProviders)].join(", ")}.`,
    );
  }
  console.log("Restart Yuru to see them.");
}

try {
  main();
} catch (error) {
  fail(`Migration failed: ${errorMessage(error)}`);
}
