import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";

export interface ResolvedWorktreePathLink {
  worktreeId: string;
  kind: "file" | "directory";
  path: string;
}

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
    "worktreeFiles:showPathMenu": {
      args: Type.Tuple([WorktreeId, FilePath]),
      result: Type.Unsafe<void>({}),
    },
    "worktreeFiles:write": {
      args: Type.Tuple([WorktreeId, FilePath, FileContent]),
      result: Type.Unsafe<void>({}),
    },
  },
};
