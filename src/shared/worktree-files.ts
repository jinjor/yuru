import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";

export interface FileTreeNode {
  id: string;
  path: string;
  name: string;
  kind: "file" | "directory";
  children: FileTreeNode[] | null;
}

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
    "worktreeFiles:listRecent": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<string[]>({}),
    },
    "worktreeFiles:recordRecent": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
    "worktreeFiles:resolvePathLink": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<ResolvedPathLink | null>({}),
    },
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
    "worktreeFiles:directory": {
      params: Type.Tuple([AbsolutePath, RelativePath]),
      value: Type.Unsafe<FileTreeNode[] | null>({}),
    },
  },
};
