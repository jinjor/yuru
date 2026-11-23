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
