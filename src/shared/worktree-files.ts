import Type, { type TSchema } from "typebox";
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

export interface WorktreeFilesInvokes {
  "worktreeFiles:listAll": { result: Result<string[]> };
  // Cmd+P で開いたときの初期候補。新しく開いた順の相対パス。
  "worktreeFiles:listRecent": { result: Result<string[]> };
  "worktreeFiles:recordRecent": { result: void };
  // ターミナルのパスリンクの解決。相対パスは worktree 基準。開けなければ null。
  "worktreeFiles:resolvePathTarget": { result: PathTarget | null };
  "worktreeFiles:read": { result: Result<string | null> };
  // ディレクトリの今の中身を 1 回だけ読む。購読 (worktreeFiles:directory) の知らせを待たずに
  // 読みたいとき (作られたばかりのファイルを見せるときなど) に使う。
  "worktreeFiles:listDirectory": { result: Result<FileTreeNode[] | null> };
  // 右ペインのファイル名の右クリックメニュー。パスのコピーと、OS のファイルマネージャーでの表示を出す。
  // filePath は worktree 内なら worktree 基準の相対パス、外なら絶対パス (外は相対パスのコピーを出さない)。
  "worktreeFiles:showPathMenu": { result: void };
  "worktreeFiles:write": { result: Result<void> };
}

export const worktreeFilesInvokeArgs = {
  "worktreeFiles:listAll": Type.Tuple([WorktreeId]),
  "worktreeFiles:listRecent": Type.Tuple([WorktreeId]),
  "worktreeFiles:recordRecent": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:resolvePathTarget": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:read": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:listDirectory": Type.Tuple([AbsolutePath, RelativePath]),
  "worktreeFiles:showPathMenu": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:write": Type.Tuple([WorktreeId, FilePath, Type.String() /* content */]),
} satisfies { [K in keyof WorktreeFilesInvokes]: TSchema };

export interface WorktreeFilesTopics {
  // Files のツリーの、絶対パス rootPath の下の relativePath のディレクトリ 1 段ぶん。購読して
  // いる間は監視し、中身が変わると届く。ディレクトリが無ければ null (表示中に消えるのは普通に
  // 起こる)。
  "worktreeFiles:directory": { value: Result<FileTreeNode[] | null> };
}

export const worktreeFilesTopicParams = {
  "worktreeFiles:directory": Type.Tuple([AbsolutePath, RelativePath]),
} satisfies { [K in keyof WorktreeFilesTopics]: TSchema };
