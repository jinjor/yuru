import Type, { type Static } from "typebox";

export const LayoutState = Type.Object({
  sidebarWidth: Type.Number(),
  explorerWidth: Type.Number(),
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
    "layout:state": {
      params: Type.Tuple([]),
      value: Type.Unsafe<LayoutState | null>({}),
    },
  },
};
