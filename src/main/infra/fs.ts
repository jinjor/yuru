import fs from "fs";
import { isErrnoException } from "./errno.js";

export async function readRegularFile(absolutePath: string): Promise<Buffer | null> {
  if ((await statRegularFile(absolutePath)) === null) {
    return null;
  }
  return await fs.promises.readFile(absolutePath);
}

export async function statRegularFile(absolutePath: string): Promise<fs.Stats | null> {
  const stat = await statExisting(absolutePath);
  return stat?.isFile() ? stat : null;
}

export async function statPathKind(targetPath: string): Promise<"file" | "directory" | null> {
  const stats = await statExisting(targetPath);
  return stats?.isFile() ? "file" : stats?.isDirectory() ? "directory" : null;
}

export async function statExisting(targetPath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(targetPath);
  } catch (error) {
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}

export async function resolveExistingRealPath(targetPath: string): Promise<string | null> {
  try {
    return await fs.promises.realpath(targetPath);
  } catch (error) {
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}
