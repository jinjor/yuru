import os from "os";
import path from "path";

const claudeDir = path.join(os.homedir(), ".claude");
const sessionsDir = path.join(claudeDir, "sessions");
const projectsDir = path.join(claudeDir, "projects");
const historyPath = path.join(claudeDir, "history.jsonl");

export function getClaudeHistoryPath(): string {
  return historyPath;
}

export function getClaudeSessionFilePath(project: string, sessionId: string): string {
  return path.join(projectsDir, project.replace(/[/.]/g, "-"), `${sessionId}.jsonl`);
}

export function getPidFilePath(pid: number): string {
  return path.join(sessionsDir, `${pid}.json`);
}
