import fs from "fs";
import { DatabaseSync } from "node:sqlite";
import { getDevinSessionsDbPath } from "./paths.js";

interface DevinSessionRow {
  agentSessionId: string;
  workDir: string;
  title: string;
  createdAt: number;
  lastActivityAt: number;
}

interface DevinMessage {
  role: string;
  content: string;
}

const LAST_MESSAGE_SCAN_LIMIT = 200;

const warnedErrors = new Set<string>();
function warnStoreRead(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (warnedErrors.has(message)) {
    return;
  }
  warnedErrors.add(message);
  console.warn("[Yuru] failed to read the devin session store", error);
}

export function queryDevinStore<T>(run: (db: DatabaseSync) => T, fallback: T): T {
  const dbPath = getDevinSessionsDbPath();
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

function readSessionColumns(db: DatabaseSync): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(sessions)`).all() as unknown[];
  const columns = new Set<string>();
  for (const row of rows) {
    const name = (row as { name?: unknown })?.name;
    if (typeof name === "string") {
      columns.add(name);
    }
  }
  return columns;
}

export function readSessionRows(db: DatabaseSync): DevinSessionRow[] {
  const columns = readSessionColumns(db);
  if (!columns.has("id") || !columns.has("working_directory")) {
    return [];
  }
  const select = ["id", "working_directory", "title", "created_at", "last_activity_at"]
    .filter((column) => columns.has(column))
    .join(", ");
  const rows = db
    .prepare(`SELECT ${select} FROM sessions${columns.has("hidden") ? " WHERE hidden = 0" : ""}`)
    .all() as unknown[];
  return rows.flatMap((row) => {
    const parsed = parseSessionRow(row);
    return parsed ? [parsed] : [];
  });
}

function parseSessionRow(row: unknown): DevinSessionRow | null {
  if (typeof row !== "object" || row === null) {
    return null;
  }
  const maybe = row as {
    id?: unknown;
    working_directory?: unknown;
    title?: unknown;
    created_at?: unknown;
    last_activity_at?: unknown;
  };
  if (typeof maybe.id !== "string" || typeof maybe.working_directory !== "string") {
    return null;
  }
  return {
    agentSessionId: maybe.id,
    workDir: maybe.working_directory,
    title: typeof maybe.title === "string" ? maybe.title : "",
    createdAt: typeof maybe.created_at === "number" ? maybe.created_at * 1000 : 0,
    lastActivityAt: typeof maybe.last_activity_at === "number" ? maybe.last_activity_at * 1000 : 0,
  };
}

export function readSessionRow(db: DatabaseSync, agentSessionId: string): DevinSessionRow | null {
  const columns = readSessionColumns(db);
  if (!columns.has("id") || !columns.has("working_directory")) {
    return null;
  }
  const select = ["id", "working_directory", "title", "created_at", "last_activity_at"]
    .filter((column) => columns.has(column))
    .join(", ");
  const row = db
    .prepare(
      `SELECT ${select} FROM sessions WHERE id = ?${columns.has("hidden") ? " AND hidden = 0" : ""}`,
    )
    .get(agentSessionId);
  return parseSessionRow(row);
}

export function listSessionIds(db: DatabaseSync): Set<string> {
  const rows = db.prepare(`SELECT id FROM sessions`).all() as unknown[];
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row === "object" && row !== null) {
      const id = (row as { id?: unknown }).id;
      if (typeof id === "string") {
        ids.add(id);
      }
    }
  }
  return ids;
}

export function hasSessionRow(db: DatabaseSync, agentSessionId: string): boolean {
  const columns = readSessionColumns(db);
  const row = db
    .prepare(
      `SELECT 1 AS one FROM sessions WHERE id = ?${columns.has("hidden") ? " AND hidden = 0" : ""}`,
    )
    .get(agentSessionId);
  return row !== undefined;
}

function parseMessage(raw: unknown): DevinMessage | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const maybe = raw as { role?: unknown; content?: unknown };
  if (typeof maybe.role !== "string") {
    return null;
  }
  return {
    role: maybe.role,
    content: typeof maybe.content === "string" ? maybe.content : "",
  };
}

function parseChatMessageContent(raw: string): string | null {
  try {
    return parseMessage(JSON.parse(raw))?.content ?? null;
  } catch {
    return null;
  }
}

export function readLastAssistantMessage(
  db: DatabaseSync,
  agentSessionId: string,
): { text: string; timestamp: number } | null {
  const rows = db
    .prepare(
      `SELECT chat_message, created_at FROM message_nodes
       WHERE session_id = ?
         AND json_valid(chat_message)
         AND json_extract(chat_message, '$.role') = 'assistant'
       ORDER BY node_id DESC LIMIT ?`,
    )
    .all(agentSessionId, LAST_MESSAGE_SCAN_LIMIT) as unknown[];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const { chat_message: raw, created_at } = row as {
      chat_message?: unknown;
      created_at?: unknown;
    };
    if (typeof raw !== "string") {
      continue;
    }
    const content = parseChatMessageContent(raw);
    if (content !== null && content.trim() !== "") {
      return {
        text: content,
        timestamp: typeof created_at === "number" ? created_at * 1000 : 0,
      };
    }
  }
  return null;
}

export function readUserMessageContents(
  db: DatabaseSync,
  agentSessionIds: readonly string[],
): Map<string, string[]> {
  const contentsBySession = new Map<string, string[]>();
  if (agentSessionIds.length === 0) {
    return contentsBySession;
  }
  const placeholders = agentSessionIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT session_id, chat_message FROM message_nodes
       WHERE session_id IN (${placeholders})
         AND json_valid(chat_message)
         AND json_extract(chat_message, '$.role') = 'user'`,
    )
    .all(...agentSessionIds) as unknown[];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const { session_id: sessionId, chat_message: raw } = row as {
      session_id?: unknown;
      chat_message?: unknown;
    };
    if (typeof sessionId !== "string" || typeof raw !== "string") {
      continue;
    }
    const content = parseChatMessageContent(raw);
    if (content !== null) {
      const contents = contentsBySession.get(sessionId) ?? [];
      contents.push(content);
      contentsBySession.set(sessionId, contents);
    }
  }
  return contentsBySession;
}
