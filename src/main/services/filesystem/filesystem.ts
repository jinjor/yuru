import path from "path";
import type { DirectoryEntry } from "../../../shared/filesystem.js";
import { popupMenu } from "../../infra/electron/menu.js";
import type { Errors } from "../errors/index.js";
import { listDirectory } from "./directory.js";
import { watchDirectory } from "./directory-watcher.js";
import { buildPathMenuItems } from "./path-menu.js";

function assertAbsoluteRoot(rootPath: string): void {
  if (!path.isAbsolute(rootPath)) {
    throw new Error("Directory root must be an absolute path");
  }
}

export class Filesystem {
  private readonly errors: Errors;

  constructor(services: { errors: Errors }) {
    this.errors = services.errors;
  }

  async listDirectory(rootPath: string, relativePath: string): Promise<DirectoryEntry[] | null> {
    assertAbsoluteRoot(rootPath);
    return await listDirectory(rootPath, relativePath);
  }

  watchDirectory(rootPath: string, relativePath: string, onChange: () => void): () => void {
    assertAbsoluteRoot(rootPath);
    return watchDirectory(rootPath, relativePath, onChange, (error) => {
      this.errors.recordAppWarning(this.errors.formatAppError(error));
    });
  }

  showPathMenu(absolutePath: string, relativePath: string | null): void {
    void popupMenu(buildPathMenuItems(absolutePath, relativePath));
  }
}
