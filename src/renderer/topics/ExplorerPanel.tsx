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
import { FileDiff, Folder, Search } from "lucide-react";
import type { WorktreeGitState } from "../../shared/changes";
import { useCommandShortcut } from "../lib/useCommandShortcut";
import { useElementSize } from "../lib/useElementSize";
import type { PreviewSelection } from "../preview/previewSelection";
import { ChangesPane } from "../changes/ChangesPane";
import { FilesPane, type FilesPaneHandle } from "../files/FilesPane";
import { CodeSearchPane } from "../search/CodeSearchPane";
import { PanelHeader } from "../lib/PanelHeader";
import { Tab } from "../lib/Tab";
import { useLive } from "../lib/useLive";
import styles from "./ExplorerPanel.module.css";

// git の状態が届くまでの空の状態。描画のたびに別の配列にならないよう、1 つを使い回す。
const noGitState: WorktreeGitState = {
  pathStates: [],
  changedPaths: [],
  conflictedFiles: [],
  stagedFiles: [],
  unstagedFiles: [],
  committedChanges: null,
};

export type ExplorerTab = "changes" | "files" | "search";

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
  // 選んでいるタブ。worktree を切り替えて作り直しても同じタブを出せるよう、呼び出し側が持つ。
  activeTab: ExplorerTab;
  onActiveTabChange: (tab: ExplorerTab) => void;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  // ターミナルへドロップしたときに貼るパスの頭 (repo のルートから worktree まで)。
  terminalDropPathPrefix: string;
  previewSelection: PreviewSelection | null;
  ref?: Ref<ExplorerPanelHandle>;
  worktreeId: string;
  // Files の worktree のツリーのルート。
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
  // 検索入力へフォーカスを促す合図。hidden の間 CodeSearchPane の effect は動かないため、
  // ショートカットの受け口は常にマウントされているこちらに置く。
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
  const showSearch = useCallback(() => selectTab("search"), [selectTab]);
  const filesPaneRef = useRef<FilesPaneHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      showDirectory(path: string): void {
        // hidden の間 FilesPane の handle は外れているので、タブの切り替えを即座に反映してから呼ぶ。
        flushSync(() => {
          onActiveTabChange("files");
        });
        if (!filesPaneRef.current) {
          throw new Error("Files pane handle is missing after switching to the Files tab");
        }
        filesPaneRef.current.showDirectory(path);
      },
    }),
    [onActiveTabChange],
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
      <Activity mode={activeTab === "search" ? "visible" : "hidden"}>
        <CodeSearchPane
          focusRequest={searchFocusRequest}
          narrow={isNarrow}
          onPreviewSelectionChange={onPreviewSelectionChange}
          previewSelection={previewSelection}
          worktreeId={worktreeId}
        />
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
