import os from "os";
import path from "path";

// シェルのチルダ展開と同じく、先頭の "~" または "~/" をホームディレクトリに置き換える。
// 実在確認はせず、文字列の形だけで変換する。
export function expandHomePath(inputPath: string): string {
  if (inputPath === "~") {
    return os.homedir();
  }
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

// candidatePath が parentPath そのもの、または parentPath 配下にあるかを判定する。parentPath の
// 外を指す相対 path は、.. そのものか .. と区切り文字で始まる。..foo のような名前の子は配下。
// ドライブが違うなど相対 path にできない時は、絶対 path が返る。
export function isPathWithin(parentPath: string, candidatePath: string): boolean {
  const relativePath = path.relative(path.resolve(parentPath), path.resolve(candidatePath));
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}
