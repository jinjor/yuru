import fs from "fs";
import path from "path";
import type {
  FileTreeNode,
  ResolvedPathLink,
  ResolvedWorktreePathLink,
} from "../../../shared/worktree-files.js";
import { execBuffer } from "../../infra/exec.js";
import { isErrnoException } from "../../infra/errno.js";
import { statPathKind } from "../../infra/fs.js";
import { expandHomePath, isPathWithin } from "../../infra/path.js";
import { normalizeRelativePath, resolvePathUnderRoot } from "./utils.js";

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

async function resolvePathLinkInWorktree(
  worktreePath: string,
  rawPath: string,
): Promise<ResolvedPathLink | null> {
  const basePath = path.resolve(worktreePath);
  const absolutePath = path.resolve(basePath, expandHomePath(rawPath));
  const kind = await statPathKind(absolutePath);
  if (!kind) {
    return null;
  }
  if (!isPathWithin(basePath, absolutePath)) {
    return { kind, path: absolutePath };
  }
  return { kind, path: normalizeRelativePath(path.relative(basePath, absolutePath)) };
}

export interface WorktreeRoot {
  worktreeId: string;
  worktreePath: string;
}

function findContainingWorktree(
  worktrees: readonly WorktreeRoot[],
  absolutePath: string,
): WorktreeRoot | null {
  let found: WorktreeRoot | null = null;
  for (const worktree of worktrees) {
    if (
      isPathWithin(worktree.worktreePath, absolutePath) &&
      (!found || worktree.worktreePath.length > found.worktreePath.length)
    ) {
      found = worktree;
    }
  }
  return found;
}

export async function resolvePathLinkAcrossWorktrees(
  worktrees: readonly WorktreeRoot[],
  rawPath: string,
): Promise<ResolvedWorktreePathLink[]> {
  if (worktrees.length === 0) {
    return [];
  }
  const primary = worktrees[0];
  const expandedPath = expandHomePath(rawPath);
  const fromPrimary = path.resolve(primary.worktreePath, expandedPath);
  const containing = findContainingWorktree(worktrees, fromPrimary);

  if (path.isAbsolute(expandedPath) || containing?.worktreeId !== primary.worktreeId) {
    const worktree = containing ?? primary;
    const resolved = await resolvePathLinkInWorktree(worktree.worktreePath, fromPrimary);
    return resolved ? [{ ...resolved, worktreeId: worktree.worktreeId }] : [];
  }

  return (
    await Promise.all(
      worktrees.map(async (worktree): Promise<ResolvedWorktreePathLink | null> => {
        const resolved = await resolvePathLinkInWorktree(worktree.worktreePath, expandedPath);
        return resolved ? { ...resolved, worktreeId: worktree.worktreeId } : null;
      }),
    )
  ).filter((candidate) => candidate !== null);
}

export async function writeFile(
  workingRoot: string,
  filePath: string,
  content: string,
): Promise<void> {
  const targetPath = resolvePathUnderRoot(workingRoot, filePath);
  const handle = await fs.promises.open(targetPath, "r+");
  try {
    const { bytesWritten } = await handle.write(content, 0, "utf-8");
    await handle.truncate(bytesWritten);
  } finally {
    await handle.close();
  }
}

export async function listAllFiles(workingRoot: string): Promise<string[]> {
  const [trackedBuffer, untrackedBuffer] = await Promise.all([
    execBuffer("git", ["ls-files", "-z", "--cached", "--stage"], workingRoot),
    execBuffer("git", ["ls-files", "-z", "--others", "--exclude-standard"], workingRoot),
  ]);
  const tracked = parseStagedRecords(trackedBuffer.toString("utf-8"));
  const untracked = splitNulSeparated(untrackedBuffer.toString("utf-8"));
  return [...tracked, ...untracked];
}

function parseStagedRecords(text: string): string[] {
  const paths: string[] = [];
  for (const record of splitNulSeparated(text)) {
    const tabIndex = record.indexOf("\t");
    if (tabIndex < 0) {
      continue;
    }
    const mode = record.slice(0, record.indexOf(" "));
    if (mode === "160000") {
      continue;
    }
    paths.push(record.slice(tabIndex + 1));
  }
  return paths;
}

function splitNulSeparated(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const parts = text.split("\0");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}

export async function listDirectory(
  rootPath: string,
  relativePath: string,
): Promise<FileTreeNode[] | null> {
  const targetPath = resolvePathUnderRoot(rootPath, relativePath);
  const entries = await readDirectoryEntries(targetPath);
  if (!entries) {
    return null;
  }

  const nodes = await Promise.all(
    entries
      .filter((entry) => entry.name !== ".git")
      .map(async (entry) => {
        const entryPath = path.join(targetPath, entry.name);
        const entryRelativePath = normalizeRelativePath(path.relative(rootPath, entryPath));
        const isDirectory = await detectDirectory(entryPath, entry);
        return {
          id: entryRelativePath,
          path: entryRelativePath,
          name: entry.name,
          kind: isDirectory ? "directory" : "file",
          children: isDirectory ? [] : null,
        } satisfies FileTreeNode;
      }),
  );

  nodes.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === "directory" ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return nodes;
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
