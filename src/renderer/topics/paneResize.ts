import type { MouseEvent as ReactMouseEvent } from "react";

// topic と main の画面の仕切りのドラッグ。ペインの大きさは App が持ち、どの画面でも同じにする。
export interface PaneResize {
  // 中央の列と右ペインの仕切り。centerColumnWidth はドラッグを始めたときの中央の列の幅。
  startExplorerResize: (event: ReactMouseEvent<HTMLDivElement>, centerColumnWidth: number) => void;
  // コードパネルとターミナルの仕切り。centerColumnHeight は中央の列の高さ。
  startCodePanelResize: (
    event: ReactMouseEvent<HTMLDivElement>,
    centerColumnHeight: number,
  ) => void;
}
