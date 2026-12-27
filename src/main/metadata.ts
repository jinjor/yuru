import path from "path";
import { readJsonFile, writeJsonFile } from "./infra/json-file.js";
import { getYuruHome } from "./yuru-paths.js";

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

function parseRepoMetadata(entry: JsonObject): RepoMetadata {
  return { id: String(entry.id), repoPath: path.resolve(String(entry.repoPath)) };
}

export function loadRepoMetadata(): RepoMetadata[] {
  return loadRepoEntries(loadMetadataObject()).map(parseRepoMetadata);
}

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
