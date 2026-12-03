import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import type { Result } from "./result.js";

// path はツリーのルートからの相対パス。
export interface FileTreeNode {
  id: string;
  path: string;
  name: string;
  kind: "file" | "directory";
  children: FileTreeNode[] | null;
}

// Files のツリーがどのディレクトリを表示しているか。一覧と監視の要求で、どのディレクトリについての
// 要求かを伝える。worktree はルートのパスを main が worktreeId から引く。
// ターミナルのパスリンクの行き先。file はプレビュー、directory は Files で開く。
// path は worktree 内なら相対パス、外なら絶対パス。
export interface PathTarget {
  kind: "file" | "directory";
  path: string;
}

const AbsolutePath = Type.String();
const RelativePath = Type.String();

export const worktreeFilesContract = {
  invokes: {
    "worktreeFiles:listAll": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<Result<string[]>>({}),
    },
    // Cmd+P で開いたときの初期候補。新しく開いた順の相対パス。
    "worktreeFiles:listRecent": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<Result<string[]>>({}),
    },
    "worktreeFiles:recordRecent": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
    // ターミナルのパスリンクの解決。相対パスは worktree 基準。開けなければ null。
    "worktreeFiles:resolvePathTarget": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<PathTarget | null>({}),
    },
    "worktreeFiles:read": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<Result<string | null>>({}),
    },
    // ディレクトリの今の中身を 1 回だけ読む。購読 (worktreeFiles:directory) の知らせを待たずに
    // 読みたいとき (作られたばかりのファイルを見せるときなど) に使う。
    "worktreeFiles:listDirectory": {
      args: Type.Tuple([AbsolutePath, RelativePath]),
      result: Type.Unsafe<Result<FileTreeNode[] | null>>({}),
    },
    // 右ペインのファイル名の右クリックメニュー。パスのコピーと、OS のファイルマネージャーでの表示を出す。
    // filePath は worktree 内なら worktree 基準の相対パス、外なら絶対パス (外は相対パスのコピーを出さない)。
    "worktreeFiles:showPathMenu": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
    "worktreeFiles:write": {
      args: Type.Tuple([WorktreeId, FilePath, Type.String() /* content */]),
      result: Type.Unsafe<Result<void>>({}),
    },
  },
  topics: {
    // Files のツリーの、絶対パス rootPath の下の relativePath のディレクトリ 1 段ぶん。購読して
    // いる間は監視し、中身が変わると届く。ディレクトリが無ければ null (表示中に消えるのは普通に
    // 起こる)。
    "worktreeFiles:directory": {
      params: Type.Tuple([AbsolutePath, RelativePath]),
      value: Type.Unsafe<Result<FileTreeNode[] | null>>({}),
    },
  },
};
