import { Activity, type MouseEvent as ReactMouseEvent, useCallback, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import type { RepoListItem } from "../shared/worktrees";
import { ErrorsRow } from "./errors/ErrorsRow";
import { ProviderPlanUsageRows } from "./usage/ProviderPlanUsageRows";
import { RepoList } from "./worktrees/RepoList";
import { YuruUpdateRow } from "./yuru-update/YuruUpdateRow";
import { WorktreeView } from "./worktrees/WorktreeView";
import { EmptyState } from "./lib/EmptyState";
import { clamp, runPointerDrag } from "./lib/layout";
import { PaneResizeHandle } from "./lib/PaneResizeHandle";
import { findWorktree } from "./worktrees/repoListState";
import { useLive } from "./lib/useLive";
import styles from "./App.module.css";

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noRepos: RepoListItem[] = [];

export function App() {
  const appRef = useRef<HTMLDivElement>(null);
  const reposLive = useLive("worktrees:repoList");
  const repos = reposLive.value ?? noRepos;
  // worktree の ID は path から作るため、取得成功した一覧から消えた時点で選択を外し、
  // 同じ path に作り直されたときに勝手に選ばれないようにする。
  const [selectedWorktreeId, setSelectedWorktreeId] = useState<string | null>(null);
  if (
    selectedWorktreeId !== null &&
    reposLive.value !== undefined &&
    !reposLive.failed &&
    !findWorktree(reposLive.value, selectedWorktreeId)
  ) {
    setSelectedWorktreeId(null);
  }
  const [sidebarWidth, setSidebarWidth] = useState(390);

  const handleSidebarResizeStart = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      const appWidth = appRef.current?.clientWidth ?? 0;
      if (appWidth === 0) {
        return;
      }

      runPointerDrag("col-resize", (moveEvent) => {
        const reservedWorktreeViewWidth = selectedWorktreeId ? 520 : 640;
        const maxWidth = Math.max(220, appWidth - reservedWorktreeViewWidth);
        setSidebarWidth(clamp(startWidth + moveEvent.clientX - startX, 220, maxWidth));
      });
    },
    [selectedWorktreeId, sidebarWidth],
  );

  return (
    <div className={styles.app} ref={appRef}>
      <aside
        className={styles.sidebar}
        style={{ width: sidebarWidth, minWidth: sidebarWidth }}
        aria-label="Sidebar"
      >
        <div className={styles.sidebarSection}>
          <div className={styles.sidebarHeader}>
            <h2>Repos</h2>
          </div>
          <RepoList
            repos={repos}
            selectedWorktreeId={selectedWorktreeId}
            onSelectWorktree={setSelectedWorktreeId}
          />
        </div>
        <ProviderPlanUsageRows />
        <YuruUpdateRow />
        <ErrorsRow />
      </aside>
      <PaneResizeHandle
        orientation="vertical"
        label="Resize sidebar"
        onResizeStart={handleSidebarResizeStart}
      />
      {repos.flatMap((repo) =>
        [repo.mainWorktree, ...repo.taskWorktrees].map((worktree) => (
          <Activity
            key={worktree.worktreeId}
            mode={worktree.worktreeId === selectedWorktreeId ? "visible" : "hidden"}
          >
            <WorktreeView repo={repo} worktree={worktree} />
          </Activity>
        )),
      )}
      {!selectedWorktreeId && (
        <main className={styles.appEmpty}>
          <EmptyState>Select a worktree</EmptyState>
        </main>
      )}
    </div>
  );
}
