import fs from "fs";
import { isErrnoException } from "./errno.js";

// 絶対パスの通常ファイルを読む。不在・通常ファイルでない場合は null。
export async function readRegularFile(absolutePath: string): Promise<Buffer | null> {
  if ((await statRegularFile(absolutePath)) === null) {
    return null;
  }
  return await fs.promises.readFile(absolutePath);
}

// 中身を読まずに大きさと更新時刻だけ見る。不在・通常ファイルでない場合は null。
export async function statRegularFile(absolutePath: string): Promise<fs.Stats | null> {
  const stat = await statExisting(absolutePath);
  return stat?.isFile() ? stat : null;
}

// 通常ファイルなら "file"、ディレクトリなら "directory"、不在やその他は null。
export async function statPathKind(targetPath: string): Promise<"file" | "directory" | null> {
  const stats = await statExisting(targetPath);
  return stats?.isFile() ? "file" : stats?.isDirectory() ? "directory" : null;
}

// 不在は null。
export async function statExisting(targetPath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(targetPath);
  } catch (error) {
    // ENOTDIR はパス途中のコンポーネントがファイルだった場合。これも不在として扱う。
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}

// シンボリックリンクをたどった実体のパス。不在は null。
export async function realpathExisting(targetPath: string): Promise<string | null> {
  try {
    return await fs.promises.realpath(targetPath);
  } catch (error) {
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}
