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
