export function isAbsolutePath(filePath: string): boolean {
  return filePath.startsWith("/");
}

export function resolveRootRelativePath(rootPath: string, absolutePath: string): string | null {
  if (absolutePath === rootPath) {
    return "";
  }
  const prefix = rootPath.endsWith("/") ? rootPath : `${rootPath}/`;
  return absolutePath.startsWith(prefix) ? absolutePath.slice(prefix.length) : null;
}

export function resolveAbsolutePath(rootPath: string, relativePath: string): string {
  if (relativePath === "") {
    return rootPath;
  }
  return rootPath.endsWith("/") ? `${rootPath}${relativePath}` : `${rootPath}/${relativePath}`;
}

export function splitDirectoryPath(absolutePath: string): { name: string; parent: string } {
  const separatorIndex = absolutePath.lastIndexOf("/");
  return {
    name: absolutePath.slice(separatorIndex + 1),
    parent: separatorIndex === 0 ? "/" : absolutePath.slice(0, separatorIndex),
  };
}
