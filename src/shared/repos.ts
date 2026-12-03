import Type from "typebox";
import { RepoId } from "./arg-names.js";

export const reposContract = {
  invokes: {
    // 並び替え後の全 repo ID。渡した順がそのまま保存される。
    "repos:reorder": {
      args: Type.Tuple([Type.Array(RepoId)]),
      result: Type.Unsafe<void>({}),
    },
  },
};
