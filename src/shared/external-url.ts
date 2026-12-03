import Type, { type TSchema } from "typebox";
import { Url } from "./arg-names.js";

export interface ExternalUrlInvokes {
  // URL をブラウザなど OS の既定のアプリで開く。外部で開けないスキームは何もしない。
  "externalUrl:open": { result: void };
}

export const externalUrlInvokeArgs = {
  "externalUrl:open": Type.Tuple([Url]),
} satisfies { [K in keyof ExternalUrlInvokes]: TSchema };
