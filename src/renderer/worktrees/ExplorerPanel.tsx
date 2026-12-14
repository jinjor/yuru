import {
  Activity,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Bookmark, FileDiff, Folder, Search } from "lucide-react";
import type { Bookmark as BookmarkItem } from "../../shared/bookmarks";
import type { GitCommittedChanges, GitPathState } from "../../shared/changes";
import { useCommandShortcut } from "../lib/useCommandShortcut";
import { useElementSize } from "../lib/useElementSize";
import type { PreviewSelection } from "../preview/previewSelection";
import {
  buildChangedFiles,
  buildConflictedFiles,
  buildStagedFiles,
  buildUnstagedFiles,
} from "../lib/gitStatus";
import { ChangesPane } from "../changes/ChangesPane";
import { BookmarksPane } from "../bookmarks/BookmarksPane";
import { FilesPane, type FilesPaneHandle } from "../files/FilesPane";
import { CodeSearchPane } from "../search/CodeSearchPane";
import { PanelHeader } from "../lib/PanelHeader";
import { Tab } from "../lib/Tab";
import { useLive } from "../lib/useLive";
import styles from "./worktrees.module.css";

const noBookmarks: BookmarkItem[] = [];

type ExplorerTab = "changes" | "files" | "search" | "bookmarks";

// タブ列の見せ方。幅が足りなくなるたびに、右の段階へ落ちる。
// label: ラベルと件数 / count: アイコンと件数 / icon: アイコンだけ。
// icon はどんな件数でも 140px で収まるので、ここまで来れば必ず入る。
type ExplorerTabStage = "label" | "count" | "icon";

interface ExplorerTabItem {
  // 件数のバッジ。0 件のときは出さない (件数が無いことはバッジが無いことで伝わる)。
  count?: { label: string; value: number };
  icon: ReactNode;
  key: ExplorerTab;
  label: string;
}

// タブの中身。ラベルが出ない段階でも、読み上げと tooltip は Tab の label が持つ。
function ExplorerTabContent({ item, stage }: { item: ExplorerTabItem; stage: ExplorerTabStage }) {
  return (
    <>
      {stage === "label" ? item.label : <span className={styles.panelTabIcon}>{item.icon}</span>}
      {stage !== "icon" && item.count !== undefined && item.count.value > 0 && (
        <span className={styles.panelTabCount} aria-label={item.count.label}>
          {item.count.value}
        </span>
      )}
    </>
  );
}

// 幅を測るためだけのタブ列。実物と同じ Tab を使うので、寸法が実物からずれない。
// 段階を固定して置くため、実物が畳まれてもこちらの幅は動かない。これが動くと
// 「畳む → 収まる → 戻す」の往復になる。
// 実物と同じ panelTabs の class にはしない。そうすると「タブ列」を指す selector が
// 実物と控えの両方に当たってしまう。
function ExplorerTabProbe({
  items,
  stage,
  ref,
}: {
  items: readonly ExplorerTabItem[];
  stage: ExplorerTabStage;
  ref: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={ref} className={styles.explorerTabProbe}>
      {items.map((item) => (
        <Tab key={item.key} label={item.label} selected={false} onSelect={noop} compact>
          <ExplorerTabContent item={item} stage={stage} />
        </Tab>
      ))}
    </div>
  );
}

function noop(): void {}

export interface ExplorerPanelHandle {
  // Files タブに切り替えて、ディレクトリを展開して見せる。path は worktree 内なら worktree 基準の
  // 相対パス、外なら絶対パス。
  showDirectory: (path: string) => void;
}

interface ExplorerPanelProps {
  committedChanges: GitCommittedChanges | null;
  gitPathStates: readonly GitPathState[];
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  previewSelection: PreviewSelection | null;
  ref?: Ref<ExplorerPanelHandle>;
  width: number;
  worktreeId: string;
  // Files の worktree のツリーのルート。
  worktreePath: string;
}

export function ExplorerPanel({
  committedChanges,
  gitPathStates,
  onPreviewSelectionChange,
  previewSelection,
  ref,
  width,
  worktreeId,
  worktreePath,
}: ExplorerPanelProps) {
  const [activeTab, setActiveTab] = useState<ExplorerTab>("changes");
  // 検索入力へフォーカスを促す合図。hidden の間 CodeSearchPane の effect は動かないため、
  // ショートカットの受け口は常にマウントされているこちらに置く。
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const selectTab = useCallback((tab: ExplorerTab): void => {
    setActiveTab(tab);
    if (tab === "search") {
      setSearchFocusRequest((prev) => prev + 1);
    }
  }, []);
  const showSearch = useCallback(() => selectTab("search"), [selectTab]);
  const filesPaneRef = useRef<FilesPaneHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      showDirectory(path: string): void {
        // hidden の間 FilesPane の handle は外れているので、タブの切り替えを即座に反映してから呼ぶ。
        flushSync(() => {
          setActiveTab("files");
        });
        if (!filesPaneRef.current) {
          throw new Error("Files pane handle is missing after switching to the Files tab");
        }
        filesPaneRef.current.showDirectory(path);
      },
    }),
    [],
  );
  useCommandShortcut({ key: "f", shift: true }, showSearch);
  // タブのカウントにも使うので、一覧の取得と購読はここが持つ。
  const bookmarksLive = useLive("bookmarks", worktreeId);
  const bookmarks = bookmarksLive.failed ? noBookmarks : (bookmarksLive.value ?? noBookmarks);

  const [panelRef, panelSize] = useElementSize<HTMLDivElement>();
  const [headerRef, headerSize] = useElementSize<HTMLDivElement>();
  const contentHeight = Math.max(panelSize.height - headerSize.height, 0);
  const changedFiles = buildChangedFiles(gitPathStates);
  const conflictedFiles = buildConflictedFiles(gitPathStates);
  const stagedFiles = buildStagedFiles(gitPathStates);
  const unstagedFiles = buildUnstagedFiles(gitPathStates);

  const tabItems: readonly ExplorerTabItem[] = [
    {
      count: { label: `${changedFiles.length} changed files`, value: changedFiles.length },
      icon: <FileDiff size={14} />,
      key: "changes",
      label: "Changes",
    },
    { icon: <Folder size={14} />, key: "files", label: "Files" },
    { icon: <Search size={14} />, key: "search", label: "Search" },
    {
      count: { label: `${bookmarks.length} bookmarks`, value: bookmarks.length },
      icon: <Bookmark size={14} />,
      key: "bookmarks",
      label: "Bookmarks",
    },
  ];
  // 置ける幅と、各段階に要る幅を測って、いちばん多く見せられる段階を選ぶ。
  // 要る幅は件数の桁数で変わるので、固定の閾値では余裕があるうちから畳むことになる。
  const [tabsRef, tabsSize] = useElementSize<HTMLDivElement>();
  const [labelProbeRef, labelProbeSize] = useElementSize<HTMLDivElement>();
  const [countProbeRef, countProbeSize] = useElementSize<HTMLDivElement>();
  const tabStage: ExplorerTabStage =
    tabsSize.width === 0 || labelProbeSize.width <= tabsSize.width
      ? "label"
      : countProbeSize.width <= tabsSize.width
        ? "count"
        : "icon";

  const isNarrow = tabStage !== "label";

  return (
    <aside
      ref={panelRef}
      className={styles.explorerPanel}
      aria-label="Explorer"
      style={{ width, minWidth: width }}
    >
      <PanelHeader ref={headerRef} className={styles.panelHeaderStack}>
        <div ref={tabsRef} className={styles.panelTabs} role="tablist" aria-label="Panels">
          {tabItems.map((item) => (
            <Tab
              key={item.key}
              label={item.label}
              compact
              selected={activeTab === item.key}
              onSelect={() => selectTab(item.key)}
            >
              <ExplorerTabContent item={item} stage={tabStage} />
            </Tab>
          ))}
        </div>
        <div className={styles.panelTabsProbes} aria-hidden="true">
          <ExplorerTabProbe items={tabItems} stage="label" ref={labelProbeRef} />
          <ExplorerTabProbe items={tabItems} stage="count" ref={countProbeRef} />
        </div>
      </PanelHeader>
      <Activity mode={activeTab === "changes" ? "visible" : "hidden"}>
        <ChangesPane
          committedChanges={committedChanges}
          conflictedFiles={conflictedFiles}
          onPreviewSelectionChange={onPreviewSelectionChange}
          previewSelection={previewSelection}
          stagedFiles={stagedFiles}
          unstagedFiles={unstagedFiles}
          worktreeId={worktreeId}
        />
      </Activity>
      <Activity mode={activeTab === "search" ? "visible" : "hidden"}>
        <CodeSearchPane
          focusRequest={searchFocusRequest}
          narrow={isNarrow}
          onPreviewSelectionChange={onPreviewSelectionChange}
          previewSelection={previewSelection}
          worktreeId={worktreeId}
        />
      </Activity>
      <Activity mode={activeTab === "bookmarks" ? "visible" : "hidden"}>
        <BookmarksPane
          bookmarks={bookmarks}
          onPreviewSelectionChange={onPreviewSelectionChange}
          worktreeId={worktreeId}
        />
      </Activity>
      <Activity mode={activeTab === "files" ? "visible" : "hidden"}>
        <FilesPane
          changedFiles={changedFiles}
          gitPathStates={gitPathStates}
          height={contentHeight || 400}
          narrow={isNarrow}
          onPreviewSelectionChange={onPreviewSelectionChange}
          previewSelection={previewSelection}
          ref={filesPaneRef}
          worktreeId={worktreeId}
          worktreePath={worktreePath}
        />
      </Activity>
    </aside>
  );
}
