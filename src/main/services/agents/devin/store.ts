import fs from "fs";
import { DatabaseSync } from "node:sqlite";
import { devinSessionsDbPath } from "./paths.js";

// devin は session ストアを SQLite DB（~/.local/share/devin/cli/sessions.db）に
// 保持している。公開された契約ではなく内部ストアなので、すべての読み取りを閉じ込め、
// DB 不在・ロック・スキーマ変更があっても他 provider の session 一覧を巻き込まず空の結果を返す。

interface DevinSessionRow {
  agentSessionId: string;
  // devin は作業ディレクトリを realpath 解決してから記録する（macOS では /tmp が /private/tmp になる）。
  workDir: string;
  title: string;
  createdAt: number;
  lastActivityAt: number;
}

interface DevinMessage {
  role: string;
  content: string;
}

// session 最後のアシスタントメッセージを探すときにさかのぼる最新ノード数。
// devin は過去ノードの上にメッセージ連鎖を書き直すため、長い session でも最新の発話は末尾付近にある。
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

// ストアを読み取り専用で開いて `run` を実行し、必ず閉じる。ファイル不在・読み取り不能なら
// `fallback` を返し、SQLite 起因の失敗（ロック、スキーマ変更等）はメッセージごとに 1 回だけ
// 警告ログを出して `fallback` を返す。
export function withDevinStore<T>(run: (db: DatabaseSync) => T, fallback: T): T {
  const dbPath = devinSessionsDbPath();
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
    } catch {
      // close に失敗しても再利用できるものは残らず、プロセスの GC に回収される。
    }
  }
}

// 新旧のスキーマ差で即失敗せず縮退できるよう、ストアに実在する列一覧を取得する。
// `hidden` は後から追加された列で、無ければ除外対象がないものとして扱う。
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
    // devin はタイムスタンプをエポック秒で記録する。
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

// hidden な session は devin 自身の一覧にも出ないため Yuru でも不在扱いとする。
// hasStoredSession は resume 可否の判定に使い、provider が一覧から消した session の再開は意味がない。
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

function chatMessageContent(raw: string): string | null {
  try {
    return parseMessage(JSON.parse(raw))?.content ?? null;
  } catch {
    return null;
  }
}

// session プレビュー用に本文のある最新のアシスタントメッセージを返す。
// ツール呼び出しのみのアシスタントノードは content が空なので飛ばす。
// 非アシスタントノードをパースしないよう role 判定は SQL 側で行う。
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
    const content = chatMessageContent(raw);
    if (content !== null && content.trim() !== "") {
      return {
        text: content,
        timestamp: typeof created_at === "number" ? created_at * 1000 : 0,
      };
    }
  }
  return null;
}

// 指定された各 session に記録されたユーザーメッセージ本文を session ごとにまとめて返す。
// 候補が少ない session ID 解決で使うため、候補ごとのクエリではなく 1 回の IN クエリで引く。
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
    const content = chatMessageContent(raw);
    if (content !== null) {
      const contents = contentsBySession.get(sessionId) ?? [];
      contents.push(content);
      contentsBySession.set(sessionId, contents);
    }
  }
  return contentsBySession;
}
