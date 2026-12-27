import path from "path";
import { readJsonFile, writeJsonFile } from "./infra/json-file.js";
import { getYuruHome } from "./yuru-paths.js";

// metadata.json のうち、Yuru に登録した repo の記録。登録は yuru コマンドが書く。同じファイルを
// v1 の Yuru も読み書きするので、ここで扱わない項目 (v1 の task worktree の記録など) と、repo の
// 項目のうち知らないもの (v1 の worktree の表示順など) は、書くときにそのまま残す。
export interface RepoMetadata {
  id: string;
  repoPath: string;
}

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getMetadataPath(): string {
  return process.env.YURU_METADATA_PATH ?? path.join(getYuruHome(), "metadata.json");
}

function loadMetadataObject(): JsonObject {
  const value = readJsonFile(getMetadataPath());
  if (value === null) {
    return {};
  }
  if (!isJsonObject(value)) {
    throw new Error("Yuru metadata must be a JSON object.");
  }
  return value;
}

function loadRepoEntries(metadata: JsonObject): JsonObject[] {
  const repos = metadata.repos;
  if (repos === undefined) {
    return [];
  }
  if (!Array.isArray(repos)) {
    throw new Error("Yuru metadata `repos` must be an array.");
  }
  return repos.map((repo) => {
    if (!isJsonObject(repo) || typeof repo.id !== "string" || typeof repo.repoPath !== "string") {
      throw new Error("Yuru metadata repo entries must have string id and repoPath.");
    }
    return repo;
  });
}

// 保存データに末尾スラッシュなどの表記揺れが残っていても、読み込み時に path.resolve で揃える
// ことで、以降の文字列比較で実在するパスを取り違えない。
function parseRepoMetadata(entry: JsonObject): RepoMetadata {
  return { id: String(entry.id), repoPath: path.resolve(String(entry.repoPath)) };
}

export function loadRepoMetadata(): RepoMetadata[] {
  return loadRepoEntries(loadMetadataObject()).map(parseRepoMetadata);
}

// repo の並びや顔ぶれを書き換える。update は今の repo を受け取り、残す repo の ID を並べて返す。
export function saveRepoMetadata(update: (repos: readonly RepoMetadata[]) => string[]): void {
  const metadata = loadMetadataObject();
  const entries = loadRepoEntries(metadata);
  const entriesById = new Map(entries.map((entry) => [String(entry.id), entry]));
  const repoIds = update(entries.map(parseRepoMetadata));
  writeJsonFile(getMetadataPath(), {
    ...metadata,
    repos: repoIds.flatMap((repoId) => entriesById.get(repoId) ?? []),
  });
}
