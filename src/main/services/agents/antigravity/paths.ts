import os from "os";
import path from "path";

// ANTIGRAVITY_APP_DATA_DIR は agy 自身のアプリデータ保存先の上書き用環境変数。
// テストでは隔離されたフィクスチャディレクトリを指すように設定する。
const appDataDir =
  process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), ".gemini", "antigravity-cli");
const summariesDbPath = path.join(appDataDir, "conversation_summaries.db");
const brainDir = path.join(appDataDir, "brain");

export function antigravitySummariesDbPath(): string {
  return summariesDbPath;
}

export function antigravityTranscriptPath(conversationId: string): string {
  return path.join(brainDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
}
