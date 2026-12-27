import { memo, type RefObject, useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ResolvedWorktreePathLink, TopicWorktree } from "../../shared/topics";
import { BookmarksPane } from "../bookmarks/BookmarksPane";
import { CodePanel } from "../preview/CodePanel";
import { isExternalPath, type PreviewSelection } from "../preview/previewSelection";
import { FileSearch } from "../files/FileSearch";
import { TopicTerminalPanel } from "../sessions/TopicTerminalPanel";
import type { TerminalLinkPosition } from "../terminal-runtimes/TerminalHost";
import { ExplorerPanel, type ExplorerPanelHandle, type ExplorerTab } from "./ExplorerPanel";
import { findGitHubIssueOrPrLinks } from "./githubLinks";
import { WorktreeList } from "../worktrees/WorktreeList";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import type { PaneResize } from "./paneResize";
import { ViewColumns } from "./ViewColumns";
import { WorktreeChoicePopover } from "./WorktreeChoicePopover";

interface TopicViewProps {
  topicId: string;
  githubRepoSlug: string | null;
  // 前回選んでいた worktree。無ければ main を選ぶ。
  initialWorktreeId: string | null;
  paneResize: PaneResize;
}

// topic で開いているファイル。worktree ごとに記憶し、外のファイルは worktree をまたいで保つ。
interface OpenedFiles {
  byWorktree: Record<string, PreviewSelection>;
  external: PreviewSelection | null;
}

const noOpenedFiles: OpenedFiles = { byWorktree: {}, external: null };

interface WorktreeChoice {
  targets: ResolvedWorktreePathLink[];
  line: number | undefined;
  position: TerminalLinkPosition;
}

// ターミナルへドロップしたときに貼るパスの頭。session は repo のルートで動くので、ルートの下の
// worktree はルートからの相対パス、外の worktree は絶対パスにする。
function buildTerminalDropPathPrefix(rootPath: string, worktreePath: string): string {
  if (worktreePath === rootPath) {
    return "";
  }
  return worktreePath.startsWith(`${rootPath}/`)
    ? `${worktreePath.slice(rootPath.length + 1)}/`
    : `${worktreePath}/`;
}

// topic の画面。中央下は topic の session、右は topic の worktree とその Explorer、中央上は
// 選んだ worktree (か外) のファイルを出す。session を切り替えても worktree とコードは変えず、
// worktree を切り替えても session と Bookmarks は変えない。
export const TopicView = memo(function TopicView({
  topicId,
  githubRepoSlug,
  initialWorktreeId,
  paneResize,
}: TopicViewProps) {
  // memo の実効性を E2E で固定するための、計測専用の意図的な render 副作用。
  // hidden 中は effect が動かないため、複数 instance の計測は effect では代替できない。
  // oxlint-disable-next-line react/immutability
  window.__yuruTopicViewRenderCounts ??= {};
  // oxlint-disable-next-line react/immutability
  window.__yuruTopicViewRenderCounts[topicId] =
    (window.__yuruTopicViewRenderCounts[topicId] ?? 0) + 1;

  const worktrees = useLive("topics:worktrees", topicId).value;
  const [chosenWorktreeId, setChosenWorktreeId] = useState(initialWorktreeId);
  // 選んだ worktree が消えていたら、残っている先頭 (main) を出す。
  const selectedWorktree =
    worktrees?.find((worktree) => worktree.worktreeId === chosenWorktreeId) ?? worktrees?.[0];
  const [openedFiles, setOpenedFiles] = useState<OpenedFiles>(noOpenedFiles);
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>("changes");
  const [choice, setChoice] = useState<WorktreeChoice | null>(null);
  const explorerPanelRef = useRef<ExplorerPanelHandle>(null);

  const switchWorktree = useCallback(
    (worktreeId: string): void => {
      setChosenWorktreeId(worktreeId);
      void invoke("topics:saveSelectedWorktree", topicId, worktreeId);
    },
    [topicId],
  );

  const selectWorktree = (worktreeId: string): void => {
    if (worktreeId !== selectedWorktree?.worktreeId) {
      switchWorktree(worktreeId);
    }
  };

  const openFileInWorktree = useCallback(
    (worktreeId: string, selection: PreviewSelection): void => {
      setOpenedFiles((prev) =>
        isExternalPath(selection.path)
          ? { ...prev, external: selection }
          : { byWorktree: { ...prev.byWorktree, [worktreeId]: selection }, external: null },
      );
    },
    [],
  );

  const openTarget = useCallback(
    (worktreeId: string, kind: "file" | "directory", path: string, line?: number): void => {
      // 外のパスは worktree を切り替えずに、選んでいる worktree の画面で開く。
      if (!isExternalPath(path)) {
        flushSync(() => switchWorktree(worktreeId));
      }
      if (kind === "directory") {
        // パスの解決を待つ間に別の topic へ移っていたら、この画面は隠れていて handle が外れている。
        explorerPanelRef.current?.showDirectory(path);
        return;
      }
      openFileInWorktree(worktreeId, { path, line });
    },
    [openFileInWorktree, switchWorktree],
  );

  const handlePathLinkActivate = useCallback(
    async (rawPath: string, line: number | undefined, position: TerminalLinkPosition) => {
      const result = await invoke("topics:resolvePathLink", topicId, rawPath);
      const targets = result.ok ? result.data : [];
      if (targets.length === 0) {
        return;
      }
      if (targets.length === 1) {
        const [target] = targets;
        openTarget(target.worktreeId, target.kind, target.path, line);
        return;
      }
      setChoice({ targets, line, position });
    },
    [openTarget, topicId],
  );

  // URL リンクをクリックしたら開くだけでなく topic のブックマークにも登録する。
  // 重複は main 側で除外される。
  const handleUrlActivate = useCallback(
    (url: string): void => {
      void invoke("bookmarks:add", topicId, url);
      void invoke("externalUrl:open", url);
    },
    [topicId],
  );

  const findExtraLinks = useCallback(
    (lineText: string) => findGitHubIssueOrPrLinks(lineText, githubRepoSlug),
    [githubRepoSlug],
  );

  const chooseWorktree = (worktreeId: string, current: WorktreeChoice): void => {
    setChoice(null);
    const target = current.targets.find((candidate) => candidate.worktreeId === worktreeId);
    if (target) {
      openTarget(target.worktreeId, target.kind, target.path, current.line);
    }
  };

  const selectedWorktreeId = selectedWorktree?.worktreeId ?? null;
  const closeOpenedFile = useCallback((): void => {
    setOpenedFiles((prev) => {
      if (!selectedWorktreeId || !prev.byWorktree[selectedWorktreeId]) {
        return prev.external === null ? prev : { ...prev, external: null };
      }
      const { [selectedWorktreeId]: _, ...byWorktree } = prev.byWorktree;
      return { byWorktree, external: null };
    });
  }, [selectedWorktreeId]);
  const openSelection = (selection: PreviewSelection | null): void => {
    if (!selection) {
      closeOpenedFile();
      return;
    }
    if (selectedWorktreeId) {
      openFileInWorktree(selectedWorktreeId, selection);
    }
  };
  const openBookmarkPath = useCallback(
    (path: string): void => {
      if (selectedWorktreeId) {
        openFileInWorktree(selectedWorktreeId, { path });
      }
    },
    [openFileInWorktree, selectedWorktreeId],
  );
  // 選んでいる worktree で表示するファイル (外のファイルを開いている間はそちらを優先)。
  const activeSelection =
    openedFiles.external ??
    (selectedWorktreeId ? (openedFiles.byWorktree[selectedWorktreeId] ?? null) : null);

  return (
    <>
      <ViewColumns
        paneResize={paneResize}
        codePanel={
          activeSelection &&
          selectedWorktree && (
            <CodePanel
              path={activeSelection.path}
              line={activeSelection.line}
              scope={activeSelection.scope}
              onClose={closeOpenedFile}
              worktreeId={selectedWorktree.worktreeId}
              worktreeLabel={selectedWorktree.label}
            />
          )
        }
        terminalPanel={
          <TopicTerminalPanel
            topicId={topicId}
            onUrlActivate={handleUrlActivate}
            onPathLinkActivate={(rawPath, line, position) => {
              void handlePathLinkActivate(rawPath, line, position);
            }}
            findExtraLinks={findExtraLinks}
          />
        }
        rightColumn={
          selectedWorktree && (
            <>
              <BookmarksPane topicId={topicId} onOpenPath={openBookmarkPath} />
              <TopicExplorer
                worktrees={worktrees ?? []}
                selectedWorktree={selectedWorktree}
                topicId={topicId}
                explorerTab={explorerTab}
                explorerSelection={activeSelection}
                explorerPanelRef={explorerPanelRef}
                onExplorerTabChange={setExplorerTab}
                onSelectWorktree={selectWorktree}
                onOpenSelection={openSelection}
              />
            </>
          )
        }
      />
      {selectedWorktree && (
        <FileSearch
          key={selectedWorktree.worktreeId}
          onSelectFile={(path) => openSelection({ path })}
          openedPath={activeSelection?.path ?? null}
          worktreeId={selectedWorktree.worktreeId}
        />
      )}
      {choice && worktrees && selectedWorktree && (
        <WorktreeChoicePopover
          anchor={{ x: choice.position.x + 4, y: choice.position.y + 6, align: "start" }}
          path={choice.targets[0].path}
          worktrees={worktrees.filter((worktree) =>
            choice.targets.some((target) => target.worktreeId === worktree.worktreeId),
          )}
          selectedWorktreeId={selectedWorktree.worktreeId}
          onChoose={(worktreeId) => chooseWorktree(worktreeId, choice)}
          onClose={() => setChoice(null)}
        />
      )}
    </>
  );
});

interface TopicExplorerProps {
  worktrees: TopicWorktree[];
  selectedWorktree: TopicWorktree;
  topicId: string;
  explorerTab: ExplorerTab;
  explorerSelection: PreviewSelection | null;
  explorerPanelRef: RefObject<ExplorerPanelHandle | null>;
  onExplorerTabChange: (tab: ExplorerTab) => void;
  onSelectWorktree: (worktreeId: string) => void;
  onOpenSelection: (selection: PreviewSelection | null) => void;
}

// 右の列の worktree の一覧と、選んだ worktree の Explorer。Explorer は worktree ごとに
// 作り直し、前の worktree の結果が混ざらないようにする。
function TopicExplorer({
  worktrees,
  selectedWorktree,
  topicId,
  explorerTab,
  explorerSelection,
  explorerPanelRef,
  onExplorerTabChange,
  onSelectWorktree,
  onOpenSelection,
}: TopicExplorerProps) {
  const rootPath = worktrees[0]?.worktreePath ?? selectedWorktree.worktreePath;
  return (
    <>
      <WorktreeList
        worktrees={worktrees}
        selectedWorktreeId={selectedWorktree.worktreeId}
        topicId={topicId}
        onSelectWorktree={onSelectWorktree}
      />
      <ExplorerPanel
        key={selectedWorktree.worktreeId}
        activeTab={explorerTab}
        onActiveTabChange={onExplorerTabChange}
        onPreviewSelectionChange={onOpenSelection}
        terminalDropPathPrefix={buildTerminalDropPathPrefix(
          rootPath,
          selectedWorktree.worktreePath,
        )}
        previewSelection={explorerSelection}
        ref={explorerPanelRef}
        worktreeId={selectedWorktree.worktreeId}
        worktreePath={selectedWorktree.worktreePath}
      />
    </>
  );
}
