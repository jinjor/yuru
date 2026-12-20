import { type ReactNode, useRef } from "react";
import { PaneResizeHandle } from "../lib/PaneResizeHandle";
import type { PaneResize } from "./paneResize";
import styles from "./topics.module.css";

interface ViewColumnsProps {
  paneResize: PaneResize;
  // 開いていなければ null。
  codePanel: ReactNode;
  terminalPanel: ReactNode;
  rightColumn: ReactNode;
}

// topic と main の画面の骨組み。中央の列 (コードパネルとターミナル) と右の列を、仕切りを挟んで並べる。
export function ViewColumns({
  paneResize,
  codePanel,
  terminalPanel,
  rightColumn,
}: ViewColumnsProps) {
  const centerColumnRef = useRef<HTMLElement>(null);
  return (
    <>
      <main
        ref={centerColumnRef}
        className={`${styles.centerColumn} ${codePanel ? styles.hasCodePanel : ""}`}
      >
        {codePanel}
        {codePanel && (
          <PaneResizeHandle
            orientation="horizontal"
            label="Resize code panel"
            className={styles.centerSplitHandle}
            onResizeStart={(event) => {
              const height = centerColumnRef.current?.clientHeight ?? 0;
              if (height > 0) {
                paneResize.startCodePanelResize(event, height);
              }
            }}
          />
        )}
        {terminalPanel}
      </main>
      <PaneResizeHandle
        orientation="vertical"
        label="Resize explorer"
        onResizeStart={(event) => {
          const width = centerColumnRef.current?.clientWidth ?? 0;
          if (width > 0) {
            paneResize.startExplorerResize(event, width);
          }
        }}
      />
      <aside className={styles.rightColumn} aria-label="Right pane">
        {rightColumn}
      </aside>
    </>
  );
}
