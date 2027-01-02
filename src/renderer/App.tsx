import {
  Activity,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { LayoutState } from "../shared/layout";
import type { TopicListItem } from "../shared/topics";
import type { RepoListItem } from "../shared/worktrees";
import { ErrorsRow } from "./components/ErrorsRow";
import { ProviderPlanUsageRows } from "./components/ProviderPlanUsageRows";
import { RepoList } from "./components/RepoList";
import { YuruUpdateRow } from "./components/YuruUpdateRow";
import { TopicView } from "./components/TopicView";
import type { PaneResize } from "./components/ViewColumns";
import { EmptyState } from "./lib/EmptyState";
import { invoke } from "./lib/ipc";
import { clamp, runPointerDrag } from "./lib/layout";
import { PaneResizeHandle } from "./lib/PaneResizeHandle";
import { useLive } from "./lib/useLive";
import styles from "./App.module.css";

const noRepos: RepoListItem[] = [];
const noTopics: TopicListItem[] = [];

const DEFAULT_LAYOUT: LayoutState = { sidebarWidth: 390, explorerWidth: 375, codePanelRatio: 0.6 };
const MIN_PANE_WIDTH_PX = 220;
const MIN_CENTER_COLUMN_WIDTH_PX = 520;
const MIN_EMPTY_CENTER_COLUMN_WIDTH_PX = 640;

export function App() {
  const appRef = useRef<HTMLDivElement>(null);
  const reposLive = useLive("worktrees:repoList");
  const repos = reposLive.value ?? noRepos;
  const topicsLive = useLive("topics:state");
  const topics = topicsLive.value?.topics ?? noTopics;
  const loaded =
    reposLive.value !== undefined &&
    !reposLive.failed &&
    topicsLive.value !== undefined &&
    !topicsLive.failed;

  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [selectionRestored, setSelectionRestored] = useState(false);
  if (!selectionRestored && loaded) {
    setSelectionRestored(true);
    setSelectedTopicId(topicsLive.value?.selectedTopicId ?? null);
  }
  if (
    loaded &&
    selectedTopicId !== null &&
    !topics.some((topic) => topic.topicId === selectedTopicId)
  ) {
    setSelectedTopicId(null);
  }

  const selectTopic = useCallback((topicId: string): void => {
    setSelectedTopicId(topicId);
    void invoke("topics:saveSelectedTopic", topicId);
  }, []);
  const handleTopicClosing = useCallback((topicId: string): void => {
    setSelectedTopicId((prev) => (prev === topicId ? null : prev));
  }, []);

  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  const layoutRef = useRef(layout);
  const layoutLive = useLive("layout:state");
  const [layoutRestored, setLayoutRestored] = useState(false);
  if (!layoutRestored && layoutLive.value !== undefined) {
    setLayoutRestored(true);
    if (layoutLive.value) {
      setLayout(layoutLive.value);
    }
  }
  useLayoutEffect(() => {
    layoutRef.current = layout;
  }, [layout]);
  const updateLayout = useCallback((patch: Partial<LayoutState>): void => {
    layoutRef.current = { ...layoutRef.current, ...patch };
    setLayout(layoutRef.current);
  }, []);
  const saveLayout = useCallback((): void => {
    void invoke("layout:save", layoutRef.current);
  }, []);
  const paneResize = useMemo<PaneResize>(
    () => ({
      startExplorerResize(event, centerColumnWidth) {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = layoutRef.current.explorerWidth;
        const maxWidth = Math.max(
          MIN_PANE_WIDTH_PX,
          centerColumnWidth + startWidth - MIN_CENTER_COLUMN_WIDTH_PX,
        );
        runPointerDrag(
          "col-resize",
          (moveEvent) => {
            updateLayout({
              explorerWidth: clamp(
                startWidth - (moveEvent.clientX - startX),
                MIN_PANE_WIDTH_PX,
                maxWidth,
              ),
            });
          },
          saveLayout,
        );
      },
      startCodePanelResize(event, centerColumnHeight) {
        event.preventDefault();
        const startY = event.clientY;
        const startHeight = centerColumnHeight * layoutRef.current.codePanelRatio;
        runPointerDrag(
          "row-resize",
          (moveEvent) => {
            const minRatio = Math.min(0.75, 180 / centerColumnHeight);
            const maxRatio = Math.max(minRatio, 1 - 140 / centerColumnHeight);
            const nextRatio = (startHeight + moveEvent.clientY - startY) / centerColumnHeight;
            updateLayout({ codePanelRatio: clamp(nextRatio, minRatio, maxRatio) });
          },
          saveLayout,
        );
      },
    }),
    [saveLayout, updateLayout],
  );

  const handleSidebarResizeStart = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = layoutRef.current.sidebarWidth;
      const appWidth = appRef.current?.clientWidth ?? 0;
      if (appWidth === 0) {
        return;
      }
      runPointerDrag(
        "col-resize",
        (moveEvent) => {
          const reservedViewWidth = selectedTopicId
            ? MIN_CENTER_COLUMN_WIDTH_PX
            : MIN_EMPTY_CENTER_COLUMN_WIDTH_PX;
          const maxWidth = Math.max(MIN_PANE_WIDTH_PX, appWidth - reservedViewWidth);
          updateLayout({
            sidebarWidth: clamp(
              startWidth + moveEvent.clientX - startX,
              MIN_PANE_WIDTH_PX,
              maxWidth,
            ),
          });
        },
        saveLayout,
      );
    },
    [saveLayout, selectedTopicId, updateLayout],
  );

  return (
    <div
      className={styles.app}
      ref={appRef}
      style={
        {
          "--explorer-width": `${layout.explorerWidth}px`,
          "--code-panel-size": `${layout.codePanelRatio * 100}%`,
        } as CSSProperties
      }
    >
      <aside
        className={styles.sidebar}
        style={{ width: layout.sidebarWidth, minWidth: layout.sidebarWidth }}
        aria-label="Sidebar"
      >
        <div className={styles.sidebarSection}>
          <div className={styles.sidebarHeader}>
            <h2>Repos</h2>
          </div>
          <RepoList
            repos={repos}
            topics={topics}
            selectedTopicId={selectedTopicId}
            onSelectTopic={selectTopic}
            onTopicClosing={handleTopicClosing}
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
      {topics.map((topic) => {
        const repo = repos.find((entry) => entry.id === topic.repoId);
        return (
          repo && (
            <Activity
              key={topic.topicId}
              mode={topic.topicId === selectedTopicId ? "visible" : "hidden"}
            >
              <TopicView
                topicId={topic.topicId}
                githubRepoSlug={repo.githubRepoSlug ?? null}
                initialWorktreeId={topic.selectedWorktreeId}
                paneResize={paneResize}
              />
            </Activity>
          )
        );
      })}
      {!selectedTopicId && (
        <main className={styles.appEmpty}>
          <EmptyState>Select a topic</EmptyState>
        </main>
      )}
    </div>
  );
}
