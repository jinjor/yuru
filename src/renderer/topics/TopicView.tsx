import { memo, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { TopicWorktree } from "../../shared/topics";
import { BookmarksPane } from "../bookmarks/BookmarksPane";
import { CodePanel } from "../preview/CodePanel";
import { isExternalPath, type PreviewSelection } from "../preview/previewSelection";
import { FileSearch } from "../files/FileSearch";
import { TopicTerminalPanel } from "../sessions/TopicTerminalPanel";
import type { TerminalLinkProvider } from "../terminal-runtimes/TerminalHost";
import { ExplorerPanel, type ExplorerPanelHandle, type ExplorerTab } from "./ExplorerPanel";
import { WorktreeList } from "../worktrees/WorktreeList";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import type { PaneResize } from "./paneResize";
import { provideTerminalLinks, type PathLinkPosition } from "./terminalLinkProvider";
import { ViewColumns } from "./ViewColumns";
import { WorktreeChoicePopover } from "./WorktreeChoicePopover";

interface TopicViewProps {
  topicId: string;
  githubRepoSlug: string | null;
  // 前回選んでいた worktree。無ければ main を選ぶ。
  initialWorktreeId: string | null;
  paneResize: PaneResize;
}

// コードパネルに開いているファイルと、そのファイルの worktree。
interface OpenedFile {
  worktreeId: string;
  selection: PreviewSelection;
}

interface WorktreeChoice {
  path: string;
  line: number | undefined;
  worktreeIds: string[];
  position: PathLinkPosition;
}

// ターミナルへドロップしたときに貼るパスの頭。session は repo のルートで動くので、ルートの下の
// worktree はルートからの相対パス、外の worktree は絶対パスにする。
function toPastePathBase(rootPath: string, worktreePath: string): string {
  if (worktreePath === rootPath) {
    return "";
  }
  return worktreePath.startsWith(`${rootPath}/`)
    ? `${worktreePath.slice(rootPath.length + 1)}/`
    : `${worktreePath}/`;
}

// worktree の中のファイルを、別の worktree の同じ相対パスで開き直す。無ければ null。
async function resolveSamePath(worktreeId: string, path: string): Promise<OpenedFile | null> {
  const result = await invoke("worktreeFiles:resolvePathTarget", worktreeId, path);
  return result.ok && result.data?.kind === "file"
    ? { worktreeId, selection: { path: result.data.path } }
    : null;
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
  const [openedFile, setOpenedFile] = useState<OpenedFile | null>(null);
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>("changes");
  const [choice, setChoice] = useState<WorktreeChoice | null>(null);
  const explorerPanelRef = useRef<ExplorerPanelHandle>(null);

  // 外のファイルはどの worktree でも開けるので、選んでいる worktree で開く。
  const isExternalFile = openedFile !== null && isExternalPath(openedFile.selection.path);
  const openedFileWorktree = isExternalFile
    ? selectedWorktree
    : worktrees?.find((worktree) => worktree.worktreeId === openedFile?.worktreeId);
  const openedFileLost = openedFile !== null && worktrees !== undefined && !openedFileWorktree;

  // 開いていたファイルの worktree が消えたら、残った worktree の同じパスで開き直す (無ければ閉じる)。
  const fallbackWorktreeId = selectedWorktree?.worktreeId;
  useEffect(() => {
    if (!openedFileLost || !openedFile || !fallbackWorktreeId) {
      return;
    }
    let cancelled = false;
    void resolveSamePath(fallbackWorktreeId, openedFile.selection.path).then((next) => {
      if (!cancelled) {
        setOpenedFile(next);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [openedFileLost, openedFile, fallbackWorktreeId]);

  const switchWorktree = useCallback(
    (worktreeId: string): void => {
      setChosenWorktreeId(worktreeId);
      void invoke("topics:saveSelectedWorktree", topicId, worktreeId);
    },
    [topicId],
  );

  // 一覧で worktree を選んだとき。開いているファイルは新しい worktree の同じパスで開き直す
  // (無ければ閉じる)。外のファイルはそのまま残す。
  const selectWorktree = (worktreeId: string): void => {
    if (worktreeId === selectedWorktree?.worktreeId) {
      return;
    }
    switchWorktree(worktreeId);
    if (!openedFile || isExternalFile) {
      return;
    }
    const path = openedFile.selection.path;
    void resolveSamePath(worktreeId, path).then((next) => {
      setOpenedFile((current) => (current?.selection.path === path ? next : current));
    });
  };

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
      setOpenedFile({ worktreeId, selection: { path, line } });
    },
    [switchWorktree],
  );

  const handlePathLinkActivate = useCallback(
    async (rawPath: string, line: number | undefined, position: PathLinkPosition) => {
      const result = await invoke("topics:resolvePath", topicId, rawPath);
      const target = result.ok ? result.data : null;
      if (!target) {
        return;
      }
      if (target.kind === "choose") {
        setChoice({ path: target.path, line, worktreeIds: target.worktreeIds, position });
        return;
      }
      openTarget(target.worktreeId, target.kind, target.path, line);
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

  const provideLinks = useCallback<TerminalLinkProvider>(
    (buffer, cols, bufferLineNumber) =>
      provideTerminalLinks(buffer, cols, bufferLineNumber, {
        currentGitHubRepoSlug: githubRepoSlug,
        onUrlActivate: handleUrlActivate,
        onPathLinkActivate: (rawPath, line, position) => {
          void handlePathLinkActivate(rawPath, line, position);
        },
      }),
    [githubRepoSlug, handlePathLinkActivate, handleUrlActivate],
  );

  const chooseWorktree = async (worktreeId: string, current: WorktreeChoice): Promise<void> => {
    setChoice(null);
    const result = await invoke("worktreeFiles:resolvePathTarget", worktreeId, current.path);
    if (result.ok && result.data) {
      openTarget(worktreeId, result.data.kind, result.data.path, current.line);
    }
  };

  const selectedWorktreeId = selectedWorktree?.worktreeId ?? null;
  const openSelection = (selection: PreviewSelection | null): void => {
    setOpenedFile(
      selection && selectedWorktree ? { worktreeId: selectedWorktree.worktreeId, selection } : null,
    );
  };
  const openBookmarkPath = useCallback(
    (path: string): void => {
      if (selectedWorktreeId) {
        setOpenedFile({ worktreeId: selectedWorktreeId, selection: { path } });
      }
    },
    [selectedWorktreeId],
  );
  const closeOpenedFile = useCallback(() => setOpenedFile(null), []);
  // Explorer に渡す、選んでいる worktree で開いているファイル。
  const explorerSelection =
    openedFile && (isExternalFile || openedFile.worktreeId === selectedWorktree?.worktreeId)
      ? openedFile.selection
      : null;

  return (
    <>
      <ViewColumns
        paneResize={paneResize}
        codePanel={
          openedFile &&
          openedFileWorktree && (
            <CodePanel
              path={openedFile.selection.path}
              line={openedFile.selection.line}
              scope={openedFile.selection.scope}
              onClose={closeOpenedFile}
              worktreeId={openedFileWorktree.worktreeId}
              worktreeLabel={openedFileWorktree.label}
            />
          )
        }
        terminalPanel={
          <TopicTerminalPanel
            topicId={topicId}
            onHyperlinkActivate={handleUrlActivate}
            provideLinks={provideLinks}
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
                explorerSelection={explorerSelection}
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
          openedPath={explorerSelection?.path ?? null}
          worktreeId={selectedWorktree.worktreeId}
        />
      )}
      {choice && worktrees && selectedWorktree && (
        <WorktreeChoicePopover
          anchor={{ x: choice.position.x + 4, y: choice.position.y + 6, align: "start" }}
          path={choice.path}
          worktrees={worktrees.filter((worktree) =>
            choice.worktreeIds.includes(worktree.worktreeId),
          )}
          selectedWorktreeId={selectedWorktree.worktreeId}
          onChoose={(worktreeId) => {
            void chooseWorktree(worktreeId, choice);
          }}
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
        pastePathBase={toPastePathBase(rootPath, selectedWorktree.worktreePath)}
        previewSelection={explorerSelection}
        ref={explorerPanelRef}
        worktreeId={selectedWorktree.worktreeId}
        worktreePath={selectedWorktree.worktreePath}
      />
    </>
  );
}
