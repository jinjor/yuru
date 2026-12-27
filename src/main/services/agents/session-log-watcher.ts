import type { SessionPreview } from "./agent.js";
import { IncrementalJsonlReader } from "./incremental-jsonl-reader.js";

export interface PreviewMessage {
  text: string;
  timestamp: number;
}

interface SessionLog {
  incrementalJsonlReader: IncrementalJsonlReader;
  preview: SessionPreview | null;
}

export class SessionLogWatcher {
  private readonly logs = new Map<string, SessionLog>();
  private readonly parseEntry: (entry: unknown) => PreviewMessage | null;

  constructor(parseEntry: (entry: unknown) => PreviewMessage | null) {
    this.parseEntry = parseEntry;
  }

  async read(filePath: string): Promise<SessionPreview | null> {
    const log = this.getLog(filePath);
    const result = await log.incrementalJsonlReader.read((entry) => {
      const message = this.parseEntry(entry);
      return message && normalizePreviewText(message.text) ? message : null;
    });
    if (result === null) {
      log.preview = null;
      return null;
    }
    if (result.kind === "tail") {
      log.preview = result.entry
        ? {
            lastMessage: normalizePreviewText(result.entry.text),
            timestamp: result.entry.timestamp,
          }
        : null;
      return log.preview;
    }

    for (const entry of result.entries) {
      const message = this.parseEntry(entry);
      if (!message) {
        continue;
      }
      const lastMessage = normalizePreviewText(message.text);
      if (lastMessage && (!log.preview || message.timestamp >= log.preview.timestamp)) {
        log.preview = {
          lastMessage,
          timestamp: message.timestamp,
        };
      }
    }
    return log.preview;
  }

  private getLog(filePath: string): SessionLog {
    let log = this.logs.get(filePath);
    if (!log) {
      log = {
        incrementalJsonlReader: new IncrementalJsonlReader(filePath),
        preview: null,
      };
      this.logs.set(filePath, log);
    }
    return log;
  }
}

function normalizePreviewText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
