import fs from "fs";
import path from "path";

import { SESSION_PROVIDER_IDS, type SessionProvider } from "../../shared/sessions.js";
import { getYuruHome } from "../yuru-paths.js";

// metadata.json の中身の形と、ファイル全体の読み書き。関心ごとの読み書きは、repo の記録を repos、
// task worktree の表示順を worktrees、primary session の記録を sessions の feature が持つ。
export interface RepoMetadata {
  id: string;
  repoPath: string;
  // task worktree の表示順 (worktreePath の配列)。ユーザーが並び替えた時にだけ書かれる。
  // 実在しない path は読み出し時に捨て、ここに無い worktree は作成日時順で末尾に並ぶ。
  worktreeOrder?: string[];
}

export interface PrimarySessionMetadata {
  provider: SessionProvider;
  agentSessionId: string;
  // Directory to resume the session in (where the agent stored it). Optional
  // for backward compatibility with metadata written before this was recorded;
  // such entries predate promote support and were all created at the repo root.
  cwd?: string;
}

export interface TaskWorktreeMetadata {
  repoId: string;
  worktreePath: string;
  primarySessions: PrimarySessionMetadata[];
}

interface YuruMetadata {
  repos: RepoMetadata[];
  taskWorktrees: TaskWorktreeMetadata[];
}

export function loadMetadata(): YuruMetadata {
  const metadataPath = getMetadataPath();
  if (!fs.existsSync(metadataPath)) {
    return { repos: [], taskWorktrees: [] };
  }
  return parseMetadata(JSON.parse(fs.readFileSync(metadataPath, "utf8")));
}

function parseMetadata(value: unknown): YuruMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Yuru metadata must be a JSON object.");
  }
  const maybe = value as { repos?: unknown; taskWorktrees?: unknown };
  return {
    repos: parseRepos(maybe.repos),
    taskWorktrees: parseTaskWorktrees(maybe.taskWorktrees),
  };
}

function parseRepos(value: unknown): RepoMetadata[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("Yuru metadata `repos` must be an array.");
  }
  return value.map(parseRepo);
}

function parseRepo(value: unknown): RepoMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Yuru metadata repo entries must be objects.");
  }
  const maybe = value as { id?: unknown; repoPath?: unknown; worktreeOrder?: unknown };
  if (typeof maybe.id !== "string" || typeof maybe.repoPath !== "string") {
    throw new Error("Yuru metadata repo entries must have string id and repoPath.");
  }
  const repo: RepoMetadata = { id: maybe.id, repoPath: maybe.repoPath };
  if (maybe.worktreeOrder !== undefined) {
    if (
      !Array.isArray(maybe.worktreeOrder) ||
      maybe.worktreeOrder.some((worktreePath) => typeof worktreePath !== "string")
    ) {
      throw new Error("Yuru metadata repo worktreeOrder must be an array of strings.");
    }
    repo.worktreeOrder = maybe.worktreeOrder;
  }
  return repo;
}

function parseTaskWorktrees(value: unknown): TaskWorktreeMetadata[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("Yuru metadata `taskWorktrees` must be an array.");
  }
  return value.map(parseTaskWorktree);
}

function parseTaskWorktree(value: unknown): TaskWorktreeMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Yuru metadata taskWorktree entries must be objects.");
  }
  const maybe = value as {
    repoId?: unknown;
    worktreePath?: unknown;
    primarySessions?: unknown;
    primarySession?: unknown;
  };
  if (typeof maybe.repoId !== "string" || typeof maybe.worktreePath !== "string") {
    throw new Error("Yuru metadata taskWorktree entries must have string repoId and worktreePath.");
  }
  const entry: TaskWorktreeMetadata = {
    repoId: maybe.repoId,
    worktreePath: maybe.worktreePath,
    primarySessions: [],
  };
  if (maybe.primarySessions !== undefined) {
    if (!Array.isArray(maybe.primarySessions)) {
      throw new Error("Yuru metadata taskWorktree primarySessions must be an array.");
    }
    entry.primarySessions = maybe.primarySessions.map(parsePrimarySession);
  } else if (maybe.primarySession !== undefined) {
    entry.primarySessions = [parsePrimarySession(maybe.primarySession)];
  }
  return entry;
}

function parsePrimarySession(value: unknown): PrimarySessionMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Yuru metadata primarySession must be an object.");
  }
  const maybe = value as {
    provider?: unknown;
    agentSessionId?: unknown;
    providerSessionId?: unknown;
    cwd?: unknown;
  };
  // 旧 schema の providerSessionId は読み込み時に agentSessionId として扱い、
  // 以後の書き込みは agentSessionId だけを使う。
  const agentSessionId = maybe.agentSessionId ?? maybe.providerSessionId;
  if (
    !SESSION_PROVIDER_IDS.includes(maybe.provider as SessionProvider) ||
    typeof agentSessionId !== "string"
  ) {
    throw new Error(
      `Yuru metadata primarySession must have provider ${SESSION_PROVIDER_IDS.join("|")} and string agentSessionId.`,
    );
  }
  if (maybe.cwd !== undefined && typeof maybe.cwd !== "string") {
    throw new Error("Yuru metadata primarySession cwd must be a string.");
  }
  const primarySession: PrimarySessionMetadata = {
    provider: maybe.provider as SessionProvider,
    agentSessionId,
  };
  if (maybe.cwd !== undefined) {
    primarySession.cwd = maybe.cwd;
  }
  return primarySession;
}

export function saveMetadata(metadata: YuruMetadata): void {
  const metadataPath = getMetadataPath();
  fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
  // 直接書くと、書いている最中のファイルを読んだ側が途中までの JSON を受け取る
  // (Yuru は同時に複数起動できる)。同じディレクトリに書いてから rename すると、
  // 読み手には差し替え前か後のどちらかしか見えない。
  const writingPath = `${metadataPath}.${process.pid}.writing`;
  fs.writeFileSync(writingPath, `${JSON.stringify(metadata, null, 2)}\n`);
  fs.renameSync(writingPath, metadataPath);
}

function getMetadataPath(): string {
  return process.env.YURU_METADATA_PATH ?? path.join(getYuruHome(), "metadata.json");
}
