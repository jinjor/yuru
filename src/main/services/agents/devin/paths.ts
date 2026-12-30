import os from "os";
import path from "path";

const sessionsDbPath =
  process.env.CHISEL_SESSION_DB ??
  path.join(os.homedir(), ".local", "share", "devin", "cli", "sessions.db");

export function getDevinSessionsDbPath(): string {
  return sessionsDbPath;
}
