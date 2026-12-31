import { type ReactNode, useRef } from "react";
import { PaneResizeHandle } from "../../lib/PaneResizeHandle";
import type { PaneResize } from "./paneResize";
import styles from "./ViewColumns.module.css";

interface ViewColumnsProps {
  paneResize: PaneResize;
  codePanel: ReactNode;
  terminalPanel: ReactNode;
  rightColumn: ReactNode;
}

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
