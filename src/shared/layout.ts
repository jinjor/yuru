import Type, { type Static } from "typebox";

// 仕切りをドラッグして決めたペインの大きさ。再起動しても同じ大きさで開く。
export const LayoutState = Type.Object({
  sidebarWidth: Type.Number(),
  explorerWidth: Type.Number(),
  // 中央の列で、コードパネルが占める高さの割合。
  codePanelRatio: Type.Number(),
});
export type LayoutState = Static<typeof LayoutState>;

export const layoutContract = {
  invokes: {
    "layout:save": {
      args: Type.Tuple([LayoutState]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    // 保存したペインの大きさ。まだ保存していなければ null。
    "layout:state": {
      params: Type.Tuple([]),
      value: Type.Unsafe<LayoutState | null>({}),
    },
  },
};
