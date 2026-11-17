import path from "path";

// 区切りを "/" にそろえた相対パスにする。
export function normalizeRelativePath(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

// rootPath の下の relativePath を絶対パスにする。rootPath の外に出るパスは拒否する。
export function resolvePathUnderRoot(rootPath: string, relativePath = ""): string {
  const basePath = path.resolve(rootPath);
  const targetPath = relativePath ? path.resolve(basePath, relativePath) : basePath;
  const relative = path.relative(basePath, targetPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Invalid path");
  }
  return targetPath;
}
