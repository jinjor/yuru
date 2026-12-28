import fs from "fs";
import path from "path";

const MAX_PENDING_PATHS = 1_000;

interface FileChange {
  path: string;
  kind: "changed" | "deleted";
}

export class FileChangeLog {
  private readonly rootPath: string;
  private readonly watcher: fs.FSWatcher;
  private readonly pendingPaths = new Set<string>();
  private incomplete = false;

  constructor(rootPath: string) {
    this.rootPath = rootPath;
    this.watcher = fs.watch(rootPath, { recursive: true }, (_event, fileName) => {
      this.recordChange(fileName);
    });
    this.watcher.on("error", () => {
      this.incomplete = true;
    });
  }

  hasMissedChanges(): boolean {
    this.incomplete ||= Array.from(this.pendingPaths).some(
      (pendingPath) => fs.statSync(pendingPath, { throwIfNoEntry: false })?.isDirectory() ?? false,
    );
    return this.incomplete;
  }

  takeChanges(): FileChange[] {
    this.hasMissedChanges();
    const changes = Array.from(this.pendingPaths, (changedPath): FileChange => {
      return { path: changedPath, kind: fs.existsSync(changedPath) ? "changed" : "deleted" };
    });
    this.pendingPaths.clear();
    return changes;
  }

  close(): void {
    this.watcher.close();
  }

  private recordChange(fileName: string | null): void {
    if (this.incomplete) {
      return;
    }
    if (fileName === null) {
      this.incomplete = true;
      return;
    }
    const [topName, ...rest] = fileName.split(path.sep);
    if (topName.startsWith(".") && (rest.length > 0 || topName === ".git")) {
      return;
    }
    this.pendingPaths.add(path.join(this.rootPath, fileName));
    if (this.pendingPaths.size > MAX_PENDING_PATHS) {
      this.incomplete = true;
      this.pendingPaths.clear();
    }
  }
}
