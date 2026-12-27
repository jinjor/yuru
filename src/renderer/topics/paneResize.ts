import type { MouseEvent as ReactMouseEvent } from "react";

export interface PaneResize {
  startExplorerResize: (event: ReactMouseEvent<HTMLDivElement>, centerColumnWidth: number) => void;
  startCodePanelResize: (
    event: ReactMouseEvent<HTMLDivElement>,
    centerColumnHeight: number,
  ) => void;
}
