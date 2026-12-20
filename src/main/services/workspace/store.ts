import path from "path";
import Type, { type Static } from "typebox";
import { Compile } from "typebox/compile";
import { AgentId } from "../../../shared/agents.js";
import { readJsonFile, writeJsonFile } from "../../infra/json-file.js";
import { getYuruHome } from "../../yuru-paths.js";

// topics.json の形。v1 の metadata.json とは別のファイルにし、同じ ~/.yuru を使う v1 の
// Yuru が知らない記録を消したり、v1 の記録を壊したりしないようにする。

// topic の session 1 件。agentSessionId は agent が session を作るまで null。cwd は agent が
// session を記録した場所で、resume のときに使う。
const StoredTopicSession = Type.Object({
  sessionId: Type.String(),
  provider: AgentId,
  agentSessionId: Type.Union([Type.String(), Type.Null()]),
  cwd: Type.String(),
});
export type StoredTopicSession = Static<typeof StoredTopicSession>;

// topic に紐づく main 以外の worktree。createdByTopic は topic の session が作ったか。
const StoredTopicWorktree = Type.Object({
  worktreePath: Type.String(),
  createdByTopic: Type.Boolean(),
});

const StoredTopic = Type.Object({
  id: Type.String(),
  repoId: Type.String(),
  name: Type.String(),
  sessions: Type.Array(StoredTopicSession),
  worktrees: Type.Array(StoredTopicWorktree),
  // 右ペインで最後に選んでいた worktree の ID。まだ選んでいなければ null。
  selectedWorktreeId: Type.Union([Type.String(), Type.Null()]),
});
export type StoredTopic = Static<typeof StoredTopic>;

const StoredSelection = Type.Union([
  Type.Object({ kind: Type.Literal("main"), repoId: Type.String() }),
  Type.Object({ kind: Type.Literal("topic"), topicId: Type.String() }),
]);

const StoredWorkspace = Type.Object({
  // 並びは repo ごとの表示順。repo をまたいだ順には意味がない。
  topics: Type.Array(StoredTopic),
  selection: Type.Union([StoredSelection, Type.Null()]),
});
export type StoredWorkspace = Static<typeof StoredWorkspace>;

const storedWorkspaceValidator = Compile(StoredWorkspace);

function storePath(): string {
  return path.join(getYuruHome(), "topics.json");
}

export function loadWorkspace(): StoredWorkspace {
  const value = readJsonFile(storePath());
  if (value === null) {
    return { topics: [], selection: null };
  }
  if (!storedWorkspaceValidator.Check(value)) {
    throw new Error(`Yuru topics (${storePath()}) are not in the expected format.`);
  }
  return {
    topics: value.topics.map((topic) => ({
      ...topic,
      worktrees: topic.worktrees.map((worktree) => ({
        ...worktree,
        worktreePath: path.resolve(worktree.worktreePath),
      })),
    })),
    selection: value.selection,
  };
}

// 読み、変え、書く。変えなかったとき (update が false を返したとき) は書かない。
export function updateWorkspace(update: (workspace: StoredWorkspace) => boolean): boolean {
  const workspace = loadWorkspace();
  if (!update(workspace)) {
    return false;
  }
  writeJsonFile(storePath(), workspace);
  return true;
}
