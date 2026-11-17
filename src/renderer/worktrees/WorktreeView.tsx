import {
  memo,
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Result } from "../../shared/ipc";
import type { AppError } from "../../shared/errors";
import type { GitDiffScope, GitPathState } from "../../shared/changes";
import type { GitReviewState } from "../../shared/review";
import type {
  WorktreeSessionSelection,
  SessionProvider,
  TerminalRuntimeId,
} from "../../shared/sessions";
import type { RepoListItem, WorktreeListItem } from "../../shared/worktrees";
import type { RateLimitStop } from "../../shared/usage";
import { DiffPreviewPanel } from "../preview/DiffPreviewPanel";
import { ExplorerPanel, type ExplorerPanelHandle } from "../explorer/ExplorerPanel";
import { FileSearch } from "../files/FileSearch";
import { TerminalBar } from "../terminal/TerminalBar";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { RateLimitStopBar } from "../terminal/RateLimitStopBar";
import { TerminalHome } from "../terminal/TerminalHome";
import { usePaneLayout } from "./usePaneLayout";
import { useWorktreeDetail } from "./useWorktreeDetail";
import type { PreviewSelection } from "../preview/previewSelection";
import {
  isEnergySavingPollingEnabled,
  isWindowFocusedAndVisible,
  startPollingLoop,
} from "../utils/polling";
import { resultDataOrNull } from "../utils/result";

interface WorktreeViewProps {
  appRef: RefObject<HTMLDivElement | null>;
  onError: (error: AppError) => void;
  providers: SessionProvider[];
  rateLimitStops: RateLimitStop[];
  repo: RepoListItem;
  sidebarWidth: number;
  worktree: WorktreeListItem;
}

interface WorktreeViewContentProps extends Omit<WorktreeViewProps, "repo"> {
  githubRepoSlug: string | null;
}

// ポーリングの結果が前回と同じ内容なら前の参照を返し、再レンダーを省く。
function keepIfUnchanged<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

export function WorktreeView({ repo, ...props }: WorktreeViewProps) {
  return <WorktreeViewContent {...props} githubRepoSlug={repo.githubRepoSlug ?? null} />;
}

const WorktreeViewContent = memo(function WorktreeViewContent({
  appRef,
  githubRepoSlug,
  onError,
  providers,
  rateLimitStops,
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

  // props で受け取るのは worktree の骨組みだけ。session と PR は自分で取得・購読する。
  const {
    detail,
    isLoaded: isDetailLoaded,
    refresh: refreshDetail,
    reorderPrimarySessions,
  } = useWorktreeDetail(worktreeId);
  const worktreeViewColumnRef = useRef<HTMLDivElement>(null);
  // この worktree で明示的に選んだ terminal runtime。null はホームを表す。
  const [selectedTerminalRuntimeId, setSelectedTerminalRuntimeId] =
    useState<TerminalRuntimeId | null>(null);
  const activeTerminalRuntimeIds = detail.activeTerminalRuntimeIds;
  // 選択した runtime が生きている間だけ表示する。fresh mount、ホーム選択、表示中 runtime
  // の exit はすべてホームになる。生死は取得した表示状態から導出するため、hidden 中の
  // exit も漏れない (復帰時に取り直す)。
  const displayedTerminalRuntimeId =
    selectedTerminalRuntimeId && activeTerminalRuntimeIds.includes(selectedTerminalRuntimeId)
      ? selectedTerminalRuntimeId
      : null;
  // 表示中の session が rate limit で止まっているときだけ帯を出す。
  const displayedRateLimitStop =
    rateLimitStops.find((stop) => stop.terminalRuntimeId === displayedTerminalRuntimeId) ?? null;
  const [previewSelection, setPreviewSelection] = useState<PreviewSelection | null>(null);
  const explorerPanelRef = useRef<ExplorerPanelHandle>(null);
  const [gitPathStates, setGitPathStates] = useState<GitPathState[]>([]);
  const [reviewState, setReviewState] = useState<GitReviewState | null>(null);
  const [headSha, setHeadSha] = useState<string | null>(null);
  const reviewMutationVersionRef = useRef(0);
  const paneLayout = usePaneLayout({
    appRef,
    sidebarWidth,
    worktreeViewColumnRef,
  });
  const currentBranch = worktree.branch;
  const currentGitHub = detail.githubPullRequest;
  const resetPreviewState = useCallback((): void => {
    setPreviewSelection(null);
  }, []);

  // resume / promote / 新規 session / standalone terminal 開始 / detach の共通ガード。
  // 実行中は後続の session 操作を無視して、二重起動や開始と解除の競合を防ぐ。
  // worktree ごとに instance が worktree の訪問中ずっと生きているため、hidden 中に完了した
  // 結果も自分自身にしか届かず、別の worktree の表示を引き戻さない。
  const isStartingRef = useRef(false);
  const startTerminalRuntime = useCallback(
    async (start: () => Promise<Result<WorktreeSessionSelection>>): Promise<void> => {
      if (isStartingRef.current) {
        return;
      }
      isStartingRef.current = true;
      try {
        const result = await start();
        if (!result.ok) {
          onError(result.error);
          return;
        }
        setSelectedTerminalRuntimeId(result.data.terminalRuntimeId);
        // 表示状態が新しい runtime を含むまでは activeTerminalRuntimeIds 側に載っておらず
        // displayedTerminalRuntimeId が一時的に null (start surface) に戻る。ガードを
        // 外すのをここまで待つことで、その間の再クリックを無視して二重起動を防ぐ。
        await refreshDetail();
      } finally {
        isStartingRef.current = false;
      }
    },
    [onError, refreshDetail],
  );

  const detachPrimarySession = useCallback(
    async (agentSessionKey: string): Promise<void> => {
      if (isStartingRef.current) {
        return;
      }
      isStartingRef.current = true;
      try {
        const result = await window.electronAPI.detachPrimarySession(worktreeId, agentSessionKey);
        if (!result.ok) {
          return;
        }
        // 取り直すと worktree の primary が消え、Terminal は既存 / 新規 session の
        // 選択肢に切り替わる。resume と違い表示の切り替えをこの再取得だけに頼るので、
        // 完了までガードを保持して古い Resume / Detach への再操作を無視する。
        await refreshDetail();
      } finally {
        isStartingRef.current = false;
      }
    },
    [refreshDetail, worktreeId],
  );

  const killingTerminalRuntimeIdsRef = useRef(new Set<TerminalRuntimeId>());
  const killTerminalRuntime = useCallback(async (terminalRuntimeId: TerminalRuntimeId) => {
    if (killingTerminalRuntimeIdsRef.current.has(terminalRuntimeId)) {
      return;
    }
    killingTerminalRuntimeIdsRef.current.add(terminalRuntimeId);
    try {
      await window.electronAPI.killTerminalRuntime(terminalRuntimeId);
    } catch (error) {
      console.error("Failed to kill terminal runtime.", error);
    } finally {
      killingTerminalRuntimeIdsRef.current.delete(terminalRuntimeId);
    }
  }, []);

  useEffect(() => {
    return window.electronAPI.onTerminalRuntimeExited((exitedTerminalRuntimeId) => {
      setSelectedTerminalRuntimeId((prev) => (prev === exitedTerminalRuntimeId ? null : prev));
    });
  }, []);

  // main worktree は選択しただけで standalone terminal を開く (生きている runtime の再利用は
  // openWorktreeTerminal の IPC 側が行う)。terminal の exit 後に自動で開き直すことはせず、
  // session start surface の Open Terminal から開く。
  const isMainWorktree = worktree.isMainWorktree === true;
  useEffect(() => {
    if (!isMainWorktree) {
      return;
    }
    void startTerminalRuntime(() => window.electronAPI.openWorktreeTerminal(worktreeId));
  }, [isMainWorktree, startTerminalRuntime, worktreeId]);

  const handlePathLinkActivate = useCallback(
    async (targetPath: string, line?: number): Promise<void> => {
      // worktree 内なら相対パス、外なら絶対パスが返る。ファイルはプレビューで、ディレクトリは Files で開ける。
      const target = await window.electronAPI.resolvePathTarget(worktreeId, targetPath);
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

  useEffect(() => {
    let cancelled = false;

    const fetchGitState = async (): Promise<void> => {
      const reviewMutationVersion = reviewMutationVersionRef.current;
      const [pathStatesResult, reviewStateResult, headShaResult] = await Promise.all([
        window.electronAPI.getGitPathStates(worktreeId),
        window.electronAPI.getReviewState(worktreeId),
        window.electronAPI.getGitHeadSha(worktreeId),
      ]);
      if (cancelled) {
        return;
      }

      setGitPathStates((prev) => keepIfUnchanged(prev, resultDataOrNull(pathStatesResult) ?? []));
      setHeadSha(resultDataOrNull(headShaResult));
      if (reviewMutationVersion === reviewMutationVersionRef.current) {
        setReviewState((prev) => keepIfUnchanged(prev, resultDataOrNull(reviewStateResult)));
      }
    };

    const stopPolling = startPollingLoop(
      fetchGitState,
      3000,
      isEnergySavingPollingEnabled() ? isWindowFocusedAndVisible : undefined,
    );

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [worktreeId]);

  const handleReviewedChange = useCallback(
    async (path: string, scope: GitDiffScope | undefined, reviewed: boolean): Promise<void> => {
      // 記録してから読み直すまでの間に返ってくる polling は、まだ古い状態を持っている。
      // version を進めておき、その結果で上書きされないようにする。
      const reviewMutationVersion = reviewMutationVersionRef.current + 1;
      reviewMutationVersionRef.current = reviewMutationVersion;
      const result = await window.electronAPI.setFileReviewed(worktreeId, path, scope, reviewed);
      if (!result.ok) {
        return;
      }
      const nextReviewState = await window.electronAPI.getReviewState(worktreeId);
      if (nextReviewState.ok && reviewMutationVersion === reviewMutationVersionRef.current) {
        reviewMutationVersionRef.current += 1;
        setReviewState(nextReviewState.data);
      }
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
        <main className="terminal-container">
          <TerminalBar
            activeTerminalRuntimeIds={activeTerminalRuntimeIds}
            currentBranch={currentBranch}
            currentGitHub={currentGitHub}
            worktreeId={worktreeId}
            primarySessions={detail.primarySessions}
            selectedTerminalRuntimeId={displayedTerminalRuntimeId}
            onKillTerminalRuntime={(terminalRuntimeId) => {
              void killTerminalRuntime(terminalRuntimeId);
            }}
            onReorderPrimarySessions={reorderPrimarySessions}
            onSelectTerminalRuntime={setSelectedTerminalRuntimeId}
          />
          {displayedRateLimitStop && (
            <RateLimitStopBar
              stop={displayedRateLimitStop}
              onContinueWhenResetChange={(continueWhenReset) => {
                void window.electronAPI.setContinueWhenRateLimitResets(
                  displayedRateLimitStop.terminalRuntimeId,
                  continueWhenReset,
                );
              }}
            />
          )}
          {displayedTerminalRuntimeId ? (
            <TerminalPanel
              key={displayedTerminalRuntimeId}
              changesPanelWidth={paneLayout.changesPanelWidth}
              currentGitHubRepoSlug={githubRepoSlug}
              isPreviewOpen={previewSelection !== null}
              onPathLinkActivate={(targetPath, line) => {
                void handlePathLinkActivate(targetPath, line);
              }}
              previewRatio={paneLayout.previewRatio}
              terminalRuntimeId={displayedTerminalRuntimeId}
              worktreeId={worktreeId}
            />
          ) : (
            <TerminalHome
              isMainWorktree={isMainWorktree}
              primarySessions={detail.primarySessions}
              primarySessionsLoaded={isDetailLoaded}
              providers={providers}
              worktreeId={worktreeId}
              onSelectPrimarySession={setSelectedTerminalRuntimeId}
              onResumePrimarySession={(agentSessionKey) => {
                void startTerminalRuntime(() =>
                  window.electronAPI.resumePrimarySession(worktreeId, agentSessionKey),
                );
              }}
              onDetachPrimarySession={(agentSessionKey) => {
                void detachPrimarySession(agentSessionKey);
              }}
              onReorderPrimarySessions={reorderPrimarySessions}
              onResumeSuggestedSession={(agentSessionKey) => {
                void startTerminalRuntime(() =>
                  window.electronAPI.resumeSuggestedSession(worktreeId, agentSessionKey),
                );
              }}
              onCreateSessionForWorktree={(provider) => {
                void startTerminalRuntime(() =>
                  window.electronAPI.createSessionForWorktree(worktreeId, provider),
                );
              }}
              onOpenWorktreeTerminal={() => {
                void startTerminalRuntime(() =>
                  window.electronAPI.openWorktreeTerminal(worktreeId),
                );
              }}
            />
          )}
        </main>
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
