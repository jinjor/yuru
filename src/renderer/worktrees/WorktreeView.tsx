import { memo, type CSSProperties, type RefObject, useCallback, useRef, useState } from "react";
import type { ErrorToastProps } from "../lib/ErrorToast";
import type { GitDiffScope, GitPathState } from "../../shared/changes";
import type { RepoListItem, WorktreeListItem } from "../../shared/worktrees";
import { DiffPreviewPanel } from "../preview/DiffPreviewPanel";
import { ExplorerPanel, type ExplorerPanelHandle } from "./ExplorerPanel";
import { FileSearch } from "../files/FileSearch";
import { TerminalContainer } from "../sessions/TerminalContainer";
import { usePaneLayout } from "./usePaneLayout";
import type { PreviewSelection } from "../preview/previewSelection";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";

interface WorktreeViewProps {
  appRef: RefObject<HTMLDivElement | null>;
  onError: (error: ErrorToastProps["error"]) => void;
  repo: RepoListItem;
  sidebarWidth: number;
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
  appRef,
  githubRepoSlug,
  onError,
  sidebarWidth,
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

  const worktreeViewColumnRef = useRef<HTMLDivElement>(null);
  const [previewSelection, setPreviewSelection] = useState<PreviewSelection | null>(null);
  const explorerPanelRef = useRef<ExplorerPanelHandle>(null);
  const gitState = useLive("changes:gitState", worktreeId).value;
  const gitPathStates = gitState?.pathStates ?? noGitPathStates;
  const reviewState = gitState?.reviewState ?? null;
  const headSha = gitState?.headSha ?? null;
  const paneLayout = usePaneLayout({
    appRef,
    sidebarWidth,
    worktreeViewColumnRef,
  });
  const resetPreviewState = useCallback((): void => {
    setPreviewSelection(null);
  }, []);

  const handlePathLinkActivate = useCallback(
    async (targetPath: string, line?: number): Promise<void> => {
      // worktree 内なら相対パス、外なら絶対パスが返る。ファイルはプレビューで、ディレクトリは Files で開ける。
      const target = await invoke("worktreeFiles:resolvePathTarget", worktreeId, targetPath);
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

  const handleReviewedChange = useCallback(
    async (path: string, scope: GitDiffScope | undefined, reviewed: boolean): Promise<void> => {
      // 記録した結果は、main が git の状態の購読に送り直す。
      await invoke("changes:setFileReviewed", worktreeId, path, scope, reviewed);
    },
    [worktreeId],
  );

  return (
    <>
      <div
        ref={worktreeViewColumnRef}
        className={`worktree-view-column ${previewSelection ? "has-preview" : ""}`}
        style={
          previewSelection
            ? ({ "--preview-size": `${paneLayout.previewRatio * 100}%` } as CSSProperties)
            : undefined
        }
      >
        {previewSelection && (
          <DiffPreviewPanel
            path={previewSelection.path}
            line={previewSelection.line}
            scope={previewSelection.scope}
            gitPathStates={gitPathStates}
            headSha={headSha}
            reviewState={reviewState}
            onReviewedChange={handleReviewedChange}
            onClose={resetPreviewState}
            worktreeId={worktreeId}
          />
        )}
        {previewSelection && (
          <div
            className="pane-resize-handle horizontal worktree-view-split-handle"
            onMouseDown={paneLayout.handlePreviewResizeStart}
            aria-hidden="true"
          />
        )}
        <TerminalContainer
          worktree={worktree}
          githubRepoSlug={githubRepoSlug}
          isPreviewOpen={previewSelection !== null}
          changesPanelWidth={paneLayout.changesPanelWidth}
          previewRatio={paneLayout.previewRatio}
          onError={onError}
          onPathLinkActivate={(targetPath, line) => {
            void handlePathLinkActivate(targetPath, line);
          }}
        />
      </div>
      <div
        className="pane-resize-handle vertical"
        onMouseDown={paneLayout.handleChangesResizeStart}
        aria-hidden="true"
      />
      <ExplorerPanel
        gitPathStates={gitPathStates}
        onError={onError}
        onPreviewSelectionChange={setPreviewSelection}
        previewSelection={previewSelection}
        ref={explorerPanelRef}
        reviewState={reviewState}
        width={paneLayout.changesPanelWidth}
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
