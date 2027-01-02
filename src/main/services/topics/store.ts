import path from "path";
import Type, { type Static } from "typebox";
import { Compile } from "typebox/compile";
import { AgentId } from "../../../shared/agents.js";
import { readJsonFile, writeJsonFile } from "../../infra/json-file.js";
import { getYuruHome } from "../../yuru-paths.js";

const StoredTopicSession = Type.Object({
  sessionId: Type.String(),
  provider: AgentId,
  agentSessionId: Type.Union([Type.String(), Type.Null()]),
  cwd: Type.String(),
});
export type StoredTopicSession = Static<typeof StoredTopicSession>;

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
  selectedWorktreeId: Type.Union([Type.String(), Type.Null()]),
});
export type StoredTopic = Static<typeof StoredTopic>;

const StoredSelection = Type.Object({ kind: Type.Literal("topic"), topicId: Type.String() });
const LegacyMainSelection = Type.Object({ kind: Type.Literal("main"), repoId: Type.String() });

const StoredTopicsFile = Type.Object({
  topics: Type.Array(StoredTopic),
  selection: Type.Union([StoredSelection, LegacyMainSelection, Type.Null()]),
});
export interface StoredTopicsFile {
  topics: StoredTopic[];
  selection: Static<typeof StoredSelection> | null;
}

const storedTopicsFileValidator = Compile(StoredTopicsFile);

function getStorePath(): string {
  return path.join(getYuruHome(), "topics.json");
}

export function loadTopicsFile(): StoredTopicsFile {
  const value = readJsonFile(getStorePath());
  if (value === null) {
    return { topics: [], selection: null };
  }
  if (!storedTopicsFileValidator.Check(value)) {
    throw new Error(`Yuru topics (${getStorePath()}) are not in the expected format.`);
  }
  return {
    topics: value.topics.map((topic) => ({
      ...topic,
      worktrees: topic.worktrees.map((worktree) => ({
        ...worktree,
        worktreePath: path.resolve(worktree.worktreePath),
      })),
    })),
    selection: value.selection?.kind === "topic" ? value.selection : null,
  };
}

export function updateTopicsFile(update: (stored: StoredTopicsFile) => boolean): boolean {
  const stored = loadTopicsFile();
  if (!update(stored)) {
    return false;
  }
  writeJsonFile(getStorePath(), stored);
  return true;
}
