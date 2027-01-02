import fs from "fs";
import path from "path";
import type { DirectoryEntry } from "../../../shared/filesystem.js";
import { isErrnoException } from "../../infra/errno.js";
import { normalizeRelativePath, resolvePathUnderRoot } from "../../infra/path.js";

async function detectDirectory(entryPath: string, dirent: fs.Dirent): Promise<boolean> {
  if (dirent.isDirectory()) {
    return true;
  }
  if (!dirent.isSymbolicLink()) {
    return false;
  }
  try {
    const stats = await fs.promises.stat(entryPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export async function listDirectory(
  rootPath: string,
  relativePath: string,
): Promise<DirectoryEntry[] | null> {
  const targetPath = resolvePathUnderRoot(rootPath, relativePath);
  const entries = await readDirectoryEntries(targetPath);
  if (!entries) {
    return null;
  }

  const results = await Promise.all(
    entries
      .filter((entry) => entry.name !== ".git")
      .map(async (entry) => {
        const entryPath = path.join(targetPath, entry.name);
        const entryRelativePath = normalizeRelativePath(path.relative(rootPath, entryPath));
        const isDirectory = await detectDirectory(entryPath, entry);
        return {
          path: entryRelativePath,
          absolutePath: entryPath,
          name: entry.name,
          kind: isDirectory ? "directory" : "file",
        } satisfies DirectoryEntry;
      }),
  );

  results.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === "directory" ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return results;
}

async function readDirectoryEntries(directoryPath: string): Promise<fs.Dirent[] | null> {
  try {
    return await fs.promises.readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}
