import { readRegularFile } from "../../infra/fs.js";
import type { FileRange } from "../../infra/language-server/language-server.js";

export class SourceTexts {
  private readonly linesByPath = new Map<string, Promise<string[]>>();

  constructor(originPath: string, originContent: string) {
    this.linesByPath.set(originPath, Promise.resolve(splitLines(originContent)));
  }

  async getLine(filePath: string, lineIndex: number): Promise<string> {
    let lines = this.linesByPath.get(filePath);
    if (!lines) {
      lines = readRegularFile(filePath).then((buffer) =>
        splitLines(buffer?.toString("utf-8") ?? ""),
      );
      this.linesByPath.set(filePath, lines);
    }
    return (await lines)[lineIndex] ?? "";
  }

  async getRangeText({ path, range }: FileRange): Promise<string> {
    const line = await this.getLine(path, range.start.line);
    return line.slice(range.start.character, range.end.character);
  }
}

function splitLines(content: string): string[] {
  return content.split(/\r\n|\r|\n/);
}
