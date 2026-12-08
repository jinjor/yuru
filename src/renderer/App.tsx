import { Activity, type MouseEvent as ReactMouseEvent, useCallback, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import type { RepoListItem } from "../shared/worktrees";
import { ErrorToast, type ErrorToastProps } from "./lib/ErrorToast";
import { ErrorsRow } from "./errors/ErrorsRow";
import { ProviderPlanUsageRows } from "./usage/ProviderPlanUsageRows";
import { RepoList } from "./worktrees/RepoList";
import { YuruUpdateRow } from "./yuru-update/YuruUpdateRow";
import { WorktreeView } from "./worktrees/WorktreeView";
import { EmptyState } from "./lib/EmptyState";
import { clamp, runPointerDrag } from "./lib/layout";
import { collectKeepAliveWorktrees, findWorktree } from "./worktrees/repoListState";
import { useLive } from "./lib/useLive";

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noRepos: RepoListItem[] = [];

export function App() {
  const appRef = useRef<HTMLDivElement>(null);
  const repos = useLive("worktrees:repoList").value ?? noRepos;
  const [selection, setSelection] = useState<string | null>(null);
  // 選んだ worktree が一覧から消えていれば、選んでいないものとして扱う。
  const selectedWorktreeId =
    selection !== null && findWorktree(repos, selection) ? selection : null;
  // 一度選択した worktree の id。keep-alive の対象 (main ∪ 訪問済み ∪ 選択中) を決める。
  // 選択解除 (削除・作成中断など) では触らない — 一度訪れた worktree はそのまま残す。
  const [visitedWorktreeIds, setVisitedWorktreeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [sidebarWidth, setSidebarWidth] = useState(390);
  const [toastError, setToastError] = useState<ErrorToastProps["error"] | null>(null);
  const keepAliveWorktrees = collectKeepAliveWorktrees(
    repos,
    selectedWorktreeId,
    visitedWorktreeIds,
  );

  const selectWorktree = useCallback((worktreeId: string): void => {
    setSelection(worktreeId);
    setVisitedWorktreeIds((prev) => (prev.has(worktreeId) ? prev : new Set(prev).add(worktreeId)));
  }, []);

  // worktree の ID は path から作るので、同じ path に作り直されると同じ ID になる。消えた時点で
  // 選択を外し、作り直された worktree が勝手に選ばれないようにする。
  const deselectWorktree = useCallback((worktreeId: string): void => {
    setSelection((prev) => (prev === worktreeId ? null : prev));
  }, []);

  const dismissToast = useCallback((): void => {
    setToastError(null);
  }, []);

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
    <div className="app" ref={appRef}>
      <aside className="sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth }}>
        <div className="sidebar-section">
          <div className="sidebar-header">
            <h2>Repos</h2>
          </div>
          <RepoList
            repos={repos}
            selectedWorktreeId={selectedWorktreeId}
            onSelectWorktree={selectWorktree}
            onWorktreeRemoved={deselectWorktree}
          />
        </div>
        <ProviderPlanUsageRows />
        <YuruUpdateRow />
        <ErrorsRow />
      </aside>
      <div
        className="pane-resize-handle vertical"
        onMouseDown={handleSidebarResizeStart}
        aria-hidden="true"
      />
      {keepAliveWorktrees.map(({ repo, worktree }) => (
        <Activity
          key={worktree.worktreeId}
          mode={worktree.worktreeId === selectedWorktreeId ? "visible" : "hidden"}
        >
          <WorktreeView
            appRef={appRef}
            repo={repo}
            sidebarWidth={sidebarWidth}
            worktree={worktree}
            onError={setToastError}
          />
        </Activity>
      ))}
      {!selectedWorktreeId && <SessionPlaceholder />}
      {toastError && <ErrorToast error={toastError} onDismiss={dismissToast} />}
    </div>
  );
}

function SessionPlaceholder() {
  return (
    <main className="terminal-container">
      <EmptyState>Select a worktree</EmptyState>
    </main>
  );
}
