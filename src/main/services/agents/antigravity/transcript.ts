// transcript.jsonl の 1 行から、ユーザーの入力 (USER_INPUT) の本文を取り出す。
export function extractUserInputContent(line: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const entry = parsed as { type?: unknown; content?: unknown };
  return entry.type === "USER_INPUT" && typeof entry.content === "string" ? entry.content : null;
}
