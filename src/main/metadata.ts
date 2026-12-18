import fs from "fs";
import path from "path";

import { getYuruHome } from "./yuru-paths.js";

// metadata.json の中身の形と、ファイル全体の読み書き。関心ごとの読み書きは、repo の記録を repos、
// task worktree の表示順を worktrees、primary session の記録を sessions の service が持つ。
export interface RepoMetadata {
  id: string;
  repoPath: string;
  // task worktree の表示順 (worktreePath の配列)。ユーザーが並び替えた時にだけ書かれる。
  // 実在しない path は読み出し時に捨て、ここに無い worktree は作成日時順で末尾に並ぶ。
  worktreeOrder?: string[];
}

export interface StoredPrimarySessionMetadata {
  // 非対応・別バージョンの provider の記録も壊さずに保持するため、保存形式では空でない文字列を受け入れる。
  provider: string;
  agentSessionId: string;
  // Directory to resume the session in (where the agent stored it). Optional
  // for backward compatibility with metadata written before this was recorded;
  // such entries predate promote support and were all created at the repo root.
  cwd?: string;
}

export interface StoredTaskWorktreeMetadata {
  repoId: string;
  worktreePath: string;
  primarySessions: StoredPrimarySessionMetadata[];
}

interface YuruMetadata {
  repos: RepoMetadata[];
  taskWorktrees: StoredTaskWorktreeMetadata[];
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
  // 保存データに末尾スラッシュなどの表記揺れが残っていても、読み込み時に Worktrees と同じ
  // path.resolve で揃えることで、以降の文字列比較で実在するパスを取り違えない。
  const repo: RepoMetadata = { id: maybe.id, repoPath: path.resolve(maybe.repoPath) };
  if (maybe.worktreeOrder !== undefined) {
    if (
      !Array.isArray(maybe.worktreeOrder) ||
      maybe.worktreeOrder.some((worktreePath) => typeof worktreePath !== "string")
    ) {
      throw new Error("Yuru metadata repo worktreeOrder must be an array of strings.");
    }
    repo.worktreeOrder = maybe.worktreeOrder.map((worktreePath) => path.resolve(worktreePath));
  }
  return repo;
}

function parseTaskWorktrees(value: unknown): StoredTaskWorktreeMetadata[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("Yuru metadata `taskWorktrees` must be an array.");
  }
  return value.map(parseTaskWorktree);
}

function parseTaskWorktree(value: unknown): StoredTaskWorktreeMetadata {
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
  const entry: StoredTaskWorktreeMetadata = {
    repoId: maybe.repoId,
    worktreePath: path.resolve(maybe.worktreePath),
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

function parsePrimarySession(value: unknown): StoredPrimarySessionMetadata {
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
  if (typeof maybe.provider !== "string" || !maybe.provider || typeof agentSessionId !== "string") {
    throw new Error(
      "Yuru metadata primarySession must have non-empty string provider and string agentSessionId.",
    );
  }
  if (maybe.cwd !== undefined && typeof maybe.cwd !== "string") {
    throw new Error("Yuru metadata primarySession cwd must be a string.");
  }
  const primarySession: StoredPrimarySessionMetadata = {
    provider: maybe.provider,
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
