import fs from "fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { getAntigravitySummariesDbPath } from "./paths.js";

interface AntigravitySessionRow {
  agentSessionId: string;
  workDir: string;
  workspaceDirs: string[];
  title: string;
  preview: string;
  lastModifiedAt: number;
}

const warnedErrors = new Set<string>();
function warnStoreRead(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (warnedErrors.has(message)) {
    return;
  }
  warnedErrors.add(message);
  console.warn("[Yuru] failed to read the antigravity session store", error);
}

export function queryAntigravityStore<T>(run: (db: DatabaseSync) => T, fallback: T): T {
  const dbPath = getAntigravitySummariesDbPath();
  if (!fs.existsSync(dbPath)) {
    return fallback;
  }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    warnStoreRead(error);
    return fallback;
  }
  try {
    return run(db);
  } catch (error) {
    warnStoreRead(error);
    return fallback;
  } finally {
    try {
      db.close();
    } catch {}
  }
}

function readSummaryColumns(db: DatabaseSync): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(conversation_summaries)`).all() as unknown[];
  const columns = new Set<string>();
  for (const row of rows) {
    const name = (row as { name?: unknown })?.name;
    if (typeof name === "string") {
      columns.add(name);
    }
  }
  return columns;
}

function buildVisibleSessionConditions(columns: ReadonlySet<string>): string[] {
  const conditions: string[] = [];
  if (columns.has("parent_conversation_id")) {
    conditions.push("parent_conversation_id = ''");
  }
  if (columns.has("nesting_depth")) {
    conditions.push("nesting_depth = 0");
  }
  if (columns.has("killed")) {
    conditions.push("killed = 0");
  }
  return conditions;
}

export function readSessionRows(db: DatabaseSync): AntigravitySessionRow[] {
  const columns = readSummaryColumns(db);
  if (!columns.has("conversation_id") || !columns.has("workspace_uris")) {
    return [];
  }
  const select = ["conversation_id", "workspace_uris", "title", "preview", "last_modified_time"]
    .filter((column) => columns.has(column))
    .join(", ");
  const conditions = buildVisibleSessionConditions(columns);
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT ${select} FROM conversation_summaries${where}`)
    .all() as unknown[];
  return rows.flatMap((row) => {
    const parsed = parseSessionRow(row);
    return parsed ? [parsed] : [];
  });
}

export function readSessionRow(
  db: DatabaseSync,
  agentSessionId: string,
): AntigravitySessionRow | null {
  const columns = readSummaryColumns(db);
  if (!columns.has("conversation_id") || !columns.has("workspace_uris")) {
    return null;
  }
  const select = ["conversation_id", "workspace_uris", "title", "preview", "last_modified_time"]
    .filter((column) => columns.has(column))
    .join(", ");
  const conditions = ["conversation_id = ?", ...buildVisibleSessionConditions(columns)];
  const row = db
    .prepare(`SELECT ${select} FROM conversation_summaries WHERE ${conditions.join(" AND ")}`)
    .get(agentSessionId);
  return parseSessionRow(row);
}

export function listSessionIds(db: DatabaseSync): Set<string> {
  const columns = readSummaryColumns(db);
  if (!columns.has("conversation_id")) {
    return new Set();
  }
  const rows = db.prepare(`SELECT conversation_id FROM conversation_summaries`).all() as unknown[];
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row === "object" && row !== null) {
      const id = (row as { conversation_id?: unknown }).conversation_id;
      if (typeof id === "string") {
        ids.add(id);
      }
    }
  }
  return ids;
}

export function hasSessionRow(db: DatabaseSync, agentSessionId: string): boolean {
  const columns = readSummaryColumns(db);
  if (!columns.has("conversation_id")) {
    return false;
  }
  const conditions = ["conversation_id = ?", ...buildVisibleSessionConditions(columns)];
  const row = db
    .prepare(`SELECT 1 AS one FROM conversation_summaries WHERE ${conditions.join(" AND ")}`)
    .get(agentSessionId);
  return row !== undefined;
}

function parseSessionRow(row: unknown): AntigravitySessionRow | null {
  if (typeof row !== "object" || row === null) {
    return null;
  }
  const maybe = row as {
    conversation_id?: unknown;
    workspace_uris?: unknown;
    title?: unknown;
    preview?: unknown;
    last_modified_time?: unknown;
  };
  if (typeof maybe.conversation_id !== "string" || typeof maybe.workspace_uris !== "string") {
    return null;
  }
  const workspaceDirs = parseWorkspaceUris(maybe.workspace_uris);
  if (workspaceDirs.length === 0) {
    return null;
  }
  return {
    agentSessionId: maybe.conversation_id,
    workDir: workspaceDirs[0],
    workspaceDirs,
    title: typeof maybe.title === "string" ? maybe.title : "",
    preview: typeof maybe.preview === "string" ? maybe.preview : "",
    lastModifiedAt: parseAntigravityTimestamp(maybe.last_modified_time),
  };
}

function parseWorkspaceUris(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const dirs: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string" || !item) {
      continue;
    }
    const dir = parseLocalPathUri(item);
    if (dir) {
      dirs.push(dir);
    }
  }
  return dirs;
}

function parseLocalPathUri(uri: string): string | null {
  if (uri.startsWith("file://")) {
    try {
      return fileURLToPath(uri);
    } catch {
      return null;
    }
  }
  return uri.startsWith("/") ? uri : null;
}

function parseAntigravityTimestamp(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw !== "string" || !raw) {
    return 0;
  }
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}
