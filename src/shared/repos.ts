import Type, { type TSchema } from "typebox";
import { RepoId } from "./arg-names.js";

export interface ReposInvokes {
  // 並び替え後の全 repo ID。渡した順がそのまま保存される。
  "repos:reorder": { result: void };
}

export const reposInvokeArgs = {
  "repos:reorder": Type.Tuple([Type.Array(RepoId)]),
} satisfies { [K in keyof ReposInvokes]: TSchema };
