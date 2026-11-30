import type { Readable } from "stream";

// 1 行 1 JSON のストリームを読む。行の途中で chunk が切れても組み立て直す。
// data イベントの中で投げた例外は呼び出し元の Promise に伝わらないので、
// 解釈に失敗したら onError に渡す。
export function readJsonLines(
  stream: Readable,
  onMessage: (message: unknown) => void,
  onError: (error: Error) => void,
): void {
  let buffer = "";
  stream.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf-8");
    let lineEnd = buffer.indexOf("\n");
    while (lineEnd !== -1) {
      const line = buffer.slice(0, lineEnd);
      buffer = buffer.slice(lineEnd + 1);
      if (line.trim()) {
        try {
          onMessage(JSON.parse(line));
        } catch (error) {
          onError(error instanceof Error ? error : new Error(String(error)));
          return;
        }
      }
      lineEnd = buffer.indexOf("\n");
    }
  });
}
