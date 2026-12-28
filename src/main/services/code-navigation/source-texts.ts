import { readRegularFile } from "../../infra/fs.js";
import type { FileRange } from "../../infra/language-server/language-server.js";

// 1 回の問い合わせの間に読む、ファイルの行。同じファイルは 1 回だけ読む。
export class SourceTexts {
  private readonly linesByPath = new Map<string, Promise<string[]>>();

  // 起点のファイルは、ディスクではなく画面に出ている本文を使う。
  constructor(originPath: string, originContent: string) {
    this.linesByPath.set(originPath, Promise.resolve(splitLines(originContent)));
  }

  // 0 始まりの行。読めないファイルや、無い行は空にする。
  async getLine(filePath: string, line: number): Promise<string> {
    let lines = this.linesByPath.get(filePath);
    if (!lines) {
      lines = readRegularFile(filePath).then((buffer) =>
        splitLines(buffer?.toString("utf-8") ?? ""),
      );
      this.linesByPath.set(filePath, lines);
    }
    return (await lines)[line] ?? "";
  }

  // 1 行に収まる範囲の文字列。
  async getRangeText({ path, range }: FileRange): Promise<string> {
    const line = await this.getLine(path, range.start.line);
    return line.slice(range.start.character, range.end.character);
  }
}

// 行の区切りは LSP の決まりに合わせる。
function splitLines(content: string): string[] {
  return content.split(/\r\n|\r|\n/);
}
