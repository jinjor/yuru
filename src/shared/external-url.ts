import Type from "typebox";
import { Url } from "./arg-names.js";

export const externalUrlContract = {
  invokes: {
    "externalUrl:open": {
      args: Type.Tuple([Url]),
      result: Type.Unsafe<void>({}),
    },
  },
};
