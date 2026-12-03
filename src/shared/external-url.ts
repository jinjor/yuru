import Type from "typebox";
import { Url } from "./arg-names.js";

export const externalUrlContract = {
  invokes: {
    // URL をブラウザなど OS の既定のアプリで開く。外部で開けないスキームは何もしない。
    "externalUrl:open": {
      args: Type.Tuple([Url]),
      result: Type.Unsafe<void>({}),
    },
  },
};
