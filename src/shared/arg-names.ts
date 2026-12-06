import Type, { type Static } from "typebox";

// 複数の service の IPC の引数のスキーマに付ける名前。何を渡すかを読み取れるようにする。
export const WorktreeId = Type.String();
export const RepoId = Type.String();
export const Oid = Type.String();
export const Url = Type.String();
// worktree 内なら worktree 基準の相対パス、外なら絶対パス。
export const FilePath = Type.String();

// session を動かす agent の CLI。
export const SESSION_PROVIDER_IDS = ["claude", "codex", "kimi", "devin", "antigravity"] as const;
export const SessionProvider = Type.Enum(SESSION_PROVIDER_IDS);
export type SessionProvider = Static<typeof SessionProvider>;
