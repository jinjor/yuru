import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";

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
// ターミナルのパスリンクの解決結果。file はプレビュー、directory は Files で開く。
// path は worktree 内なら worktree 基準の相対パス (ルート自身は "")、外なら絶対パス。
export interface ResolvedPathLink {
  kind: "file" | "directory";
  path: string;
}

export interface ResolvedWorktreePathLink extends ResolvedPathLink {
  worktreeId: string;
}

const AbsolutePath = Type.String();
const RelativePath = Type.String();
const FileContent = Type.String();

export const worktreeFilesContract = {
  invokes: {
    "worktreeFiles:listAll": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<string[]>({}),
    },
    // Cmd+P で開いたときの初期候補。新しく開いた順の相対パス。
    "worktreeFiles:listRecent": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<string[]>({}),
    },
    "worktreeFiles:recordRecent": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
    // ターミナルのパスリンクを worktree 基準で解決する。開けなければ null。
    "worktreeFiles:resolvePathLink": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<ResolvedPathLink | null>({}),
    },
    // 右ペインのファイル名の右クリックメニュー。パスのコピーと、OS のファイルマネージャーでの表示を出す。
    // filePath は worktree 内なら worktree 基準の相対パス、外なら絶対パス (外は相対パスのコピーを出さない)。
    "worktreeFiles:showPathMenu": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
    "worktreeFiles:write": {
      args: Type.Tuple([WorktreeId, FilePath, FileContent]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    // Files のツリーの、絶対パス rootPath の下の relativePath のディレクトリ 1 段ぶん。購読して
    // いる間は監視し、中身が変わると届く。ディレクトリが無ければ null (表示中に消えるのは普通に
    // 起こる)。
    "worktreeFiles:directory": {
      params: Type.Tuple([AbsolutePath, RelativePath]),
      value: Type.Unsafe<FileTreeNode[] | null>({}),
    },
  },
};
