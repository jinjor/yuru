import os from "os";
import path from "path";

// CHISEL_SESSION_DB は devin CLI 自身の session ストア保存先の上書き用環境変数。
// テストではフィクスチャ DB を指すように設定する。
const sessionsDbPath =
  process.env.CHISEL_SESSION_DB ??
  path.join(os.homedir(), ".local", "share", "devin", "cli", "sessions.db");

export function devinSessionsDbPath(): string {
  return sessionsDbPath;
}
