import {
  memo,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useRef,
  useState,
} from "react";
import type { GitPathState } from "../../shared/changes";
import type { RepoListItem, WorktreeListItem } from "../../shared/worktrees";
import { DiffPreviewPanel } from "../preview/DiffPreviewPanel";
import { ExplorerPanel, type ExplorerPanelHandle } from "./ExplorerPanel";
import { FileSearch } from "../files/FileSearch";
import { TerminalContainer } from "../sessions/TerminalContainer";
import type { PreviewSelection } from "../preview/previewSelection";
import { invoke } from "../lib/ipc";
import { clamp, runPointerDrag } from "../lib/layout";
import { useLive } from "../lib/useLive";
import "./worktrees.css";

interface WorktreeViewProps {
  repo: RepoListItem;
  worktree: WorktreeListItem;
}

interface WorktreeViewContentProps extends Omit<WorktreeViewProps, "repo"> {
  githubRepoSlug: string | null;
}

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noGitPathStates: GitPathState[] = [];

export function WorktreeView({ repo, ...props }: WorktreeViewProps) {
  return <WorktreeViewContent {...props} githubRepoSlug={repo.githubRepoSlug ?? null} />;
}

const WorktreeViewContent = memo(function WorktreeViewContent({
  githubRepoSlug,
  worktree,
}: WorktreeViewContentProps) {
  const { worktreeId } = worktree;
  // memo の実効性を E2E で固定するための、計測専用の意図的な render 副作用。
  // hidden 中は effect が動かないため、Step 3 の複数 instance 計測でも effect では代替できない。
  // oxlint-disable-next-line react/immutability
  window.__yuruWorktreeViewRenderCounts ??= {};
  // oxlint-disable-next-line react/immutability
  window.__yuruWorktreeViewRenderCounts[worktreeId] =
    (window.__yuruWorktreeViewRenderCounts[worktreeId] ?? 0) + 1;

  const worktreeViewColumnRef = useRef<HTMLElement>(null);
  const [previewSelection, setPreviewSelection] = useState<PreviewSelection | null>(null);
  const explorerPanelRef = useRef<ExplorerPanelHandle>(null);
  const gitState = useLive("changes:gitState", worktreeId).value;
  const gitPathStates = gitState?.pathStates ?? noGitPathStates;
  const committedChanges = gitState?.committedChanges ?? null;
  const headSha = gitState?.headSha ?? null;
  // 右ペインの幅と、中央の列でプレビューが占める高さの割合。どちらも仕切りをドラッグして変える。
  const [changesPanelWidth, setChangesPanelWidth] = useState(375);
  const [previewRatio, setPreviewRatio] = useState(0.6);

  const handleChangesResizeStart = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const columnWidth = worktreeViewColumnRef.current?.clientWidth ?? 0;
    if (columnWidth === 0) {
      return;
    }
    const startX = event.clientX;
    const startWidth = changesPanelWidth;
    // 中央の列に 520px を残せるところまで、右ペインを広げられる。
    const maxWidth = Math.max(220, columnWidth + startWidth - 520);
    runPointerDrag("col-resize", (moveEvent) => {
      setChangesPanelWidth(clamp(startWidth - (moveEvent.clientX - startX), 220, maxWidth));
    });
  };

  const handlePreviewResizeStart = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const columnHeight = worktreeViewColumnRef.current?.clientHeight ?? 0;
    if (columnHeight === 0) {
      return;
    }
    const startY = event.clientY;
    const startPreviewHeight = columnHeight * previewRatio;
    runPointerDrag("row-resize", (moveEvent) => {
      const minRatio = Math.min(0.75, 180 / columnHeight);
      const maxRatio = Math.max(minRatio, 1 - 140 / columnHeight);
      const nextRatio = (startPreviewHeight + moveEvent.clientY - startY) / columnHeight;
      setPreviewRatio(clamp(nextRatio, minRatio, maxRatio));
    });
  };
  const resetPreviewState = useCallback((): void => {
    setPreviewSelection(null);
  }, []);

  const handlePathLinkActivate = useCallback(
    async (targetPath: string, line?: number): Promise<void> => {
      // worktree 内なら相対パス、外なら絶対パスが返る。ファイルはプレビューで、ディレクトリは Files で開ける。
      const result = await invoke("worktreeFiles:resolvePathTarget", worktreeId, targetPath);
      const target = result.ok ? result.data : null;
      if (!target) {
        return;
      }
      if (target.kind === "directory") {
        // パスの解決を待つ間に別の worktree へ移っていたら、この画面は隠れていて handle が外れている。
        explorerPanelRef.current?.showDirectory(target.path);
        return;
      }
      setPreviewSelection({ path: target.path, line });
    },
    [worktreeId],
  );

  return (
    <>
      <main
        ref={worktreeViewColumnRef}
        className={`worktree-view-column ${previewSelection ? "has-preview" : ""}`}
        style={
          previewSelection
            ? ({ "--preview-size": `${previewRatio * 100}%` } as CSSProperties)
            : undefined
        }
      >
        {previewSelection && (
          <DiffPreviewPanel
            committedChanges={committedChanges}
            path={previewSelection.path}
            line={previewSelection.line}
            scope={previewSelection.scope}
            gitPathStates={gitPathStates}
            headSha={headSha}
            onClose={resetPreviewState}
            worktreeId={worktreeId}
          />
        )}
        {previewSelection && (
          <div
            className="pane-resize-handle horizontal worktree-view-split-handle"
            onMouseDown={handlePreviewResizeStart}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize code panel"
          />
        )}
        <TerminalContainer
          worktree={worktree}
          githubRepoSlug={githubRepoSlug}
          onPathLinkActivate={(targetPath, line) => {
            void handlePathLinkActivate(targetPath, line);
          }}
        />
      </main>
      <div
        className="pane-resize-handle vertical"
        onMouseDown={handleChangesResizeStart}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize explorer"
      />
      <ExplorerPanel
        committedChanges={committedChanges}
        gitPathStates={gitPathStates}
        onPreviewSelectionChange={setPreviewSelection}
        previewSelection={previewSelection}
        ref={explorerPanelRef}
        width={changesPanelWidth}
        worktreeId={worktreeId}
        worktreePath={worktree.worktreePath}
      />
      <FileSearch
        onSelectFile={(path) => setPreviewSelection({ path })}
        openedPath={previewSelection?.path ?? null}
        worktreeId={worktreeId}
      />
    </>
  );
});
