import Type from "typebox";

// 複数の service の IPC の引数のスキーマに付ける名前。何を渡すかを読み取れるようにする。
export const WorktreeId = Type.String();
export const RepoId = Type.String();
export const TopicId = Type.String();
export const Oid = Type.String();
export const Url = Type.String();
// worktree 内なら worktree 基準の相対パス、外なら絶対パス。
export const FilePath = Type.String();
