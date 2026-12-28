import {
  Activity,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { FileDiff, Folder, Search } from "lucide-react";
import type { GitChangeScope, WorktreeGitState } from "../../shared/changes";
import type { CodeNavigationOrigin } from "../../shared/code-navigation";
import { useCommandShortcut } from "../lib/useCommandShortcut";
import { useElementSize } from "../lib/useElementSize";
import type { PreviewSelection } from "../preview/previewSelection";
import { ChangesPane } from "../changes/ChangesPane";
import { FilesPane, type FilesPaneHandle } from "../files/FilesPane";
import { invoke } from "../lib/ipc";
import { CodeSearchPane } from "../search/CodeSearchPane";
import { ReferencesPane, type ReferencesLoad } from "../search/ReferencesPane";
import { PanelHeader } from "../lib/PanelHeader";
import { Tab } from "../lib/Tab";
import { useLive } from "../lib/useLive";
import styles from "./ExplorerPanel.module.css";

const noGitState: WorktreeGitState = {
  pathStates: [],
  changedPaths: [],
  conflictedFiles: [],
  stagedFiles: [],
  unstagedFiles: [],
  committedChanges: null,
};

export type ExplorerTab = "changes" | "files" | "search";

type ExplorerTabStage = "label" | "count" | "icon";

interface ExplorerTabItem {
  count?: { label: string; value: number };
  icon: ReactNode;
  key: ExplorerTab;
  label: string;
}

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
  showDirectory: (path: string) => void;
  // Search タブに切り替えて、参照の一覧を出す。scope は、起点のファイルを開いている差分。
  findReferences: (origin: CodeNavigationOrigin, scope: GitChangeScope | undefined) => void;
}

// 出している参照の一覧。探し直すたびに id を変える。
interface ReferenceSearch {
  id: number;
  origin: CodeNavigationOrigin;
  scope: GitChangeScope | undefined;
  load: ReferencesLoad;
}

// 参照の一覧。閉じると null になり、隠していた検索がそのまま現れる。
function useReferenceSearch(worktreeId: string): {
  referenceSearch: ReferenceSearch | null;
  startReferenceSearch: ExplorerPanelHandle["findReferences"];
  closeReferences: () => void;
} {
  const [referenceSearch, setReferenceSearch] = useState<ReferenceSearch | null>(null);
  const referenceSearchIdRef = useRef(0);
  const isSearchingRef = useRef(false);
  const closeReferences = useCallback((): void => {
    setReferenceSearch(null);
    if (isSearchingRef.current) {
      isSearchingRef.current = false;
      void invoke("codeNavigation:cancelReferenceSearch");
    }
  }, []);
  const startReferenceSearch = useCallback(
    (origin: CodeNavigationOrigin, scope: GitChangeScope | undefined): void => {
      const id = ++referenceSearchIdRef.current;
      isSearchingRef.current = true;
      setReferenceSearch({ id, origin, scope, load: { status: "loading" } });
      void invoke("codeNavigation:findReferences", worktreeId, origin).then((result) => {
        if (referenceSearchIdRef.current === id) {
          isSearchingRef.current = false;
        }
        const load: ReferencesLoad = result.ok
          ? { status: "ready", references: result.data }
          : { status: "failed", error: result.error };
        // 待っている間に閉じたか、別の参照を探し始めていたら捨てる。
        setReferenceSearch((current) => (current?.id === id ? { ...current, load } : current));
      });
    },
    [worktreeId],
  );
  useEffect(
    () => () => {
      if (isSearchingRef.current) {
        isSearchingRef.current = false;
        void invoke("codeNavigation:cancelReferenceSearch");
      }
    },
    [],
  );
  return useMemo(
    () => ({ referenceSearch, startReferenceSearch, closeReferences }),
    [referenceSearch, startReferenceSearch, closeReferences],
  );
}

interface ExplorerPanelProps {
  activeTab: ExplorerTab;
  onActiveTabChange: (tab: ExplorerTab) => void;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  terminalDropPathPrefix: string;
  previewSelection: PreviewSelection | null;
  ref?: Ref<ExplorerPanelHandle>;
  worktreeId: string;
  worktreePath: string;
}

export function ExplorerPanel({
  activeTab,
  onActiveTabChange,
  onPreviewSelectionChange,
  terminalDropPathPrefix,
  previewSelection,
  ref,
  worktreeId,
  worktreePath,
}: ExplorerPanelProps) {
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const selectTab = useCallback(
    (tab: ExplorerTab): void => {
      onActiveTabChange(tab);
      if (tab === "search") {
        setSearchFocusRequest((prev) => prev + 1);
      }
    },
    [onActiveTabChange],
  );
  const { referenceSearch, startReferenceSearch, closeReferences } = useReferenceSearch(worktreeId);
  const showSearch = useCallback(() => {
    closeReferences();
    selectTab("search");
  }, [closeReferences, selectTab]);
  const filesPaneRef = useRef<FilesPaneHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      showDirectory(path: string): void {
        flushSync(() => {
          onActiveTabChange("files");
        });
        if (!filesPaneRef.current) {
          throw new Error("Files pane handle is missing after switching to the Files tab");
        }
        filesPaneRef.current.showDirectory(path);
      },
      findReferences(origin, scope): void {
        onActiveTabChange("search");
        startReferenceSearch(origin, scope);
      },
    }),
    [onActiveTabChange, startReferenceSearch],
  );
  useCommandShortcut({ key: "f", shift: true }, showSearch);
  const gitState = useLive("changes:gitState", worktreeId).value ?? noGitState;

  const [panelRef, panelSize] = useElementSize<HTMLDivElement>();
  const [headerRef, headerSize] = useElementSize<HTMLDivElement>();
  const contentHeight = Math.max(panelSize.height - headerSize.height, 0);

  const tabItems: readonly ExplorerTabItem[] = [
    {
      count: {
        label: `${gitState.changedPaths.length} changed files`,
        value: gitState.changedPaths.length,
      },
      icon: <FileDiff size={14} />,
      key: "changes",
      label: "Changes",
    },
    { icon: <Folder size={14} />, key: "files", label: "Files" },
    { icon: <Search size={14} />, key: "search", label: "Search" },
  ];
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
    <section ref={panelRef} className={styles.explorerPanel} aria-label="Explorer">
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
          gitState={gitState}
          onPreviewSelectionChange={onPreviewSelectionChange}
          terminalDropPathPrefix={terminalDropPathPrefix}
          previewSelection={previewSelection}
          worktreeId={worktreeId}
        />
      </Activity>
      <Activity mode={activeTab === "search" && !referenceSearch ? "visible" : "hidden"}>
        <CodeSearchPane
          focusRequest={searchFocusRequest}
          narrow={isNarrow}
          onPreviewSelectionChange={onPreviewSelectionChange}
          previewSelection={previewSelection}
          worktreeId={worktreeId}
        />
      </Activity>
      <Activity mode={activeTab === "search" ? "visible" : "hidden"}>
        {referenceSearch && (
          <ReferencesPane
            key={referenceSearch.id}
            load={referenceSearch.load}
            narrow={isNarrow}
            onClose={closeReferences}
            onOpenLocation={(path, line) => {
              const { origin, scope } = referenceSearch;
              // 起点のファイルは、探したときに見ていた差分で開かないと行がずれる。
              onPreviewSelectionChange({
                path,
                line,
                scope: path === origin.path ? scope : undefined,
              });
            }}
            symbolName={referenceSearch.origin.symbolName}
            worktreeId={worktreeId}
          />
        )}
      </Activity>
      <Activity mode={activeTab === "files" ? "visible" : "hidden"}>
        <FilesPane
          changedPaths={gitState.changedPaths}
          gitPathStates={gitState.pathStates}
          height={contentHeight || 400}
          narrow={isNarrow}
          onPreviewSelectionChange={onPreviewSelectionChange}
          terminalDropPathPrefix={terminalDropPathPrefix}
          previewSelection={previewSelection}
          ref={filesPaneRef}
          worktreeId={worktreeId}
          worktreePath={worktreePath}
        />
      </Activity>
    </section>
  );
}
