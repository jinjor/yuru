import fs from "fs";
import path from "path";

// 溜めておく変更の上限。超えたら個々の変更を追うのをやめ、取りこぼしたものとして扱う。
const MAX_PENDING_PATHS = 1_000;

interface FileChange {
  path: string;
  kind: "changed" | "deleted";
}

// rootPath の下で変わったファイルを、次に取り出すまで溜める。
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

  // 何が変わったかを挙げきれないか。監視に失敗したか、変更が多すぎるか、ディレクトリごと
  // 現れたとき (中のファイルの分は知らされないことがある)。
  hasMissedChanges(): boolean {
    this.incomplete ||= Array.from(this.pendingPaths).some(
      (pendingPath) => fs.statSync(pendingPath, { throwIfNoEntry: false })?.isDirectory() ?? false,
    );
    return this.incomplete;
  }

  // 前に取り出してから変わったファイルを取り出す。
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
    // .git や、ほかの worktree を置くディレクトリなど、直下の隠しディレクトリの中は追わない。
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
