import Type from "typebox";
import { RepoId } from "./arg-names.js";

export const reposContract = {
  invokes: {
    "repos:reorder": {
      args: Type.Tuple([Type.Array(RepoId)]),
      result: Type.Unsafe<void>({}),
    },
  },
};
