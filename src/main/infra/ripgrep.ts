export async function getRipgrepPath(): Promise<string> {
  return (await import("@vscode/ripgrep")).rgPath;
}
