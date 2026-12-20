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
import "@xterm/xterm/css/xterm.css";
import type { LayoutState } from "../shared/layout";
import type { TopicListItem, WorkspaceSelection } from "../shared/workspace";
import type { RepoListItem } from "../shared/worktrees";
import { ErrorsRow } from "./errors/ErrorsRow";
import { ProviderPlanUsageRows } from "./usage/ProviderPlanUsageRows";
import { RepoList } from "./sidebar/RepoList";
import { YuruUpdateRow } from "./yuru-update/YuruUpdateRow";
import { MainView } from "./topics/MainView";
import { TopicView } from "./topics/TopicView";
import type { PaneResize } from "./topics/paneResize";
import { EmptyState } from "./lib/EmptyState";
import { invoke } from "./lib/ipc";
import { clamp, runPointerDrag } from "./lib/layout";
import { PaneResizeHandle } from "./lib/PaneResizeHandle";
import { useLive } from "./lib/useLive";
import styles from "./App.module.css";

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noRepos: RepoListItem[] = [];
const noTopics: TopicListItem[] = [];

const DEFAULT_LAYOUT: LayoutState = { sidebarWidth: 390, explorerWidth: 375, codePanelRatio: 0.6 };

// 選んでいたものが無くなったときの次の選択。topic なら同じ repo の topic、別の repo の topic、
// どちらも無ければ最初の repo の main。
function fallbackSelection(
  repos: readonly RepoListItem[],
  topics: readonly TopicListItem[],
  repoId: string | null,
): WorkspaceSelection | null {
  const topic = topics.find((entry) => entry.repoId === repoId) ?? topics.at(0);
  if (topic) {
    return { kind: "topic", topicId: topic.topicId };
  }
  const repo = repos.find((entry) => entry.id === repoId) ?? repos.at(0);
  return repo ? { kind: "main", repoId: repo.id } : null;
}

function isAvailable(
  selection: WorkspaceSelection,
  repos: readonly RepoListItem[],
  topics: readonly TopicListItem[],
): boolean {
  return selection.kind === "main"
    ? repos.some((repo) => repo.id === selection.repoId)
    : topics.some((topic) => topic.topicId === selection.topicId);
}

export function App() {
  const appRef = useRef<HTMLDivElement>(null);
  const reposLive = useLive("worktrees:repoList");
  const repos = reposLive.value ?? noRepos;
  const workspaceLive = useLive("workspace:state");
  const topics = workspaceLive.value?.topics ?? noTopics;
  const loaded =
    reposLive.value !== undefined &&
    !reposLive.failed &&
    workspaceLive.value !== undefined &&
    !workspaceLive.failed;

  // 最後に選んでいたもの。起動したときは保存してあったものを選び直す。
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  const [selectionRestored, setSelectionRestored] = useState(false);
  if (!selectionRestored && loaded) {
    setSelectionRestored(true);
    const saved = workspaceLive.value?.selection ?? null;
    setSelection(saved && isAvailable(saved, repos, topics) ? saved : null);
  }
  // 選んでいた topic や repo が無くなったら、残っているものへ移る。
  if (loaded && selection !== null && !isAvailable(selection, repos, topics)) {
    setSelection(fallbackSelection(repos, topics, null));
  }

  const select = useCallback((next: WorkspaceSelection): void => {
    setSelection(next);
    void invoke("workspace:saveSelection", next);
  }, []);
  const selectMain = useCallback((repoId: string) => select({ kind: "main", repoId }), [select]);
  const selectTopic = useCallback(
    (topicId: string) => select({ kind: "topic", topicId }),
    [select],
  );
  // 閉じる topic を選んでいたら、閉じる前に次の選択へ移る。
  const handleTopicClosing = useCallback(
    (topic: TopicListItem): void => {
      if (selection?.kind !== "topic" || selection.topicId !== topic.topicId) {
        return;
      }
      const next = fallbackSelection(
        repos,
        topics.filter((entry) => entry.topicId !== topic.topicId),
        topic.repoId,
      );
      if (next) {
        select(next);
      }
    },
    [repos, select, selection, topics],
  );

  // ペインの大きさ。保存してあれば、起動して最初に届いたときに使う。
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
  // ドラッグ中は描画を待たずに次の大きさを決めるので、最新の大きさを ref にも置いておく。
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
  // ペインの仕切りのドラッグ。描画のたびに作り直さず、topic と main の画面に同じものを渡す。
  const paneResize = useMemo<PaneResize>(
    () => ({
      startExplorerResize(event, centerColumnWidth) {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = layoutRef.current.explorerWidth;
        // 中央の列に 520px を残せるところまで、右ペインを広げられる。
        const maxWidth = Math.max(220, centerColumnWidth + startWidth - 520);
        runPointerDrag(
          "col-resize",
          (moveEvent) => {
            updateLayout({
              explorerWidth: clamp(startWidth - (moveEvent.clientX - startX), 220, maxWidth),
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

  const selectedMainRepoId = selection?.kind === "main" ? selection.repoId : null;
  const selectedTopicId = selection?.kind === "topic" ? selection.topicId : null;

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
          const reservedViewWidth = selection ? 520 : 640;
          const maxWidth = Math.max(220, appWidth - reservedViewWidth);
          updateLayout({
            sidebarWidth: clamp(startWidth + moveEvent.clientX - startX, 220, maxWidth),
          });
        },
        saveLayout,
      );
    },
    [saveLayout, selection, updateLayout],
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
            selection={selection}
            onSelectMain={selectMain}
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
      {repos.map((repo) => (
        <Activity key={repo.id} mode={repo.id === selectedMainRepoId ? "visible" : "hidden"}>
          <MainView
            repoId={repo.id}
            worktreeId={repo.mainWorktree.worktreeId}
            worktreePath={repo.mainWorktree.worktreePath}
            githubRepoSlug={repo.githubRepoSlug ?? null}
            paneResize={paneResize}
          />
        </Activity>
      ))}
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
                topicName={topic.name}
                githubRepoSlug={repo.githubRepoSlug ?? null}
                initialWorktreeId={topic.selectedWorktreeId}
                paneResize={paneResize}
              />
            </Activity>
          )
        );
      })}
      {!selectedMainRepoId && !selectedTopicId && (
        <main className={styles.appEmpty}>
          <EmptyState>Select a topic</EmptyState>
        </main>
      )}
    </div>
  );
}
