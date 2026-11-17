import {
  Activity,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import "@xterm/xterm/css/xterm.css";
import { AlertTriangle } from "lucide-react";
import type { AppError, AppErrorNotice } from "../shared/errors";
import type { RepoListItem } from "../shared/worktrees";
import type { ProviderPlanUsage, RateLimitStop } from "../shared/usage";
import { AppErrorToast } from "./errors/AppErrorToast";
import { CreateWorktreeModal, type CreateWorktreeMode } from "./worktrees/CreateWorktreeModal";
import { ErrorLogModal } from "./errors/ErrorLogModal";
import { ProviderPlanUsageRows } from "./usage/ProviderPlanUsageRows";
import { RepoList } from "./worktrees/RepoList";
import { YuruUpdateRow } from "./yuru-update/YuruUpdateRow";
import { WorktreeView } from "./worktrees/WorktreeView";
import { WorktreeRemovalDialog } from "./worktrees/WorktreeRemovalDialog";
import { EmptyState } from "./lib/EmptyState";
import { clamp, runPointerDrag } from "./lib/layout";
import {
  collectKeepAliveWorktrees,
  findWorktree,
  sortReposByIds,
  sortTaskWorktreesByPaths,
} from "./worktrees/repoListState";
import { invoke } from "./lib/ipc";
import { useLive } from "./lib/useLive";

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noPlanUsages: ProviderPlanUsage[] = [];
const noRateLimitStops: RateLimitStop[] = [];
const noErrorNotices: AppErrorNotice[] = [];
const noRepos: RepoListItem[] = [];

export function App() {
  const appRef = useRef<HTMLDivElement>(null);
  const worktreeCreateRequestRef = useRef(0);
  const { value: liveRepos, refresh: refreshRepos } = useLive("repos");
  // 並び替えと削除の結果。書き込んで読み直した一覧が届くまで、その一覧の代わりに描く。
  const [pendingRepos, setPendingRepos] = useState<{
    token: object;
    repos: RepoListItem[];
  } | null>(null);
  const repos = pendingRepos?.repos ?? liveRepos ?? noRepos;
  // 作成した直後に選んだ worktree。読み直した一覧が届くまでは、一覧に無くても選んだままにする。
  const [justCreatedWorktreeId, setJustCreatedWorktreeId] = useState<string | null>(null);
  // main のポーリングが決めるプラン利用状況。ここに居る provider が
  // インストール済みの provider でもあるので、新規セッションの選択肢もこれで決まる。
  const planUsages = useLive("usage:planUsages").value ?? noPlanUsages;
  const rateLimitStops = useLive("usage:rateLimitStops").value ?? noRateLimitStops;
  const [selection, setSelection] = useState<string | null>(null);
  // 選んだ worktree が一覧から消えていれば、選んでいないものとして扱う。
  const selectedWorktreeId =
    selection !== null && (selection === justCreatedWorktreeId || findWorktree(repos, selection))
      ? selection
      : null;
  // 一度選択した worktree の id。keep-alive の対象 (main ∪ 訪問済み ∪ 選択中) を決める。
  // 選択解除 (削除・作成中断など) では触らない — 一度訪れた worktree はそのまま残す。
  const [visitedWorktreeIds, setVisitedWorktreeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [worktreeTarget, setWorktreeTarget] = useState<string | null>(null);
  const [worktreeError, setWorktreeError] = useState<string | null>(null);
  const [removalTargetId, setRemovalTargetId] = useState<string | null>(null);
  const [removingWorktreeIds, setRemovingWorktreeIds] = useState<Set<string>>(() => new Set());
  const [sidebarWidth, setSidebarWidth] = useState(390);
  const errorNotices = useLive("errors").value ?? noErrorNotices;
  const [isErrorLogOpen, setIsErrorLogOpen] = useState(false);
  const [toastError, setToastError] = useState<AppError | null>(null);
  const removalTarget = findWorktree(repos, removalTargetId);
  // インストールされている provider だけが利用状況に現れる。
  const availableProviders = useMemo(() => planUsages.map((usage) => usage.provider), [planUsages]);
  const keepAliveWorktrees = collectKeepAliveWorktrees(
    repos,
    selectedWorktreeId,
    visitedWorktreeIds,
  );

  const selectWorktree = useCallback((worktreeId: string): void => {
    setSelection(worktreeId);
    setVisitedWorktreeIds((prev) => (prev.has(worktreeId) ? prev : new Set(prev).add(worktreeId)));
  }, []);

  const dismissToast = useCallback((): void => {
    setToastError(null);
  }, []);

  // 一覧を update で描き替え、返す関数が呼ばれたら読み直して、その値に戻す。
  const showReposUntilRefreshed = useCallback(
    (update: (current: RepoListItem[]) => RepoListItem[]): (() => void) => {
      const token = {};
      setPendingRepos((prev) => ({ token, repos: update(prev?.repos ?? liveRepos ?? noRepos) }));
      return () => {
        void refreshRepos().finally(() => {
          setPendingRepos((prev) => (prev?.token === token ? null : prev));
        });
      };
    },
    [liveRepos, refreshRepos],
  );

  const handleSidebarResizeStart = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      const appWidth = appRef.current?.clientWidth ?? 0;
      if (appWidth === 0) {
        return;
      }

      runPointerDrag("col-resize", (moveEvent) => {
        const reservedWorktreeViewWidth = selectedWorktreeId ? 520 : 640;
        const maxWidth = Math.max(220, appWidth - reservedWorktreeViewWidth);
        setSidebarWidth(clamp(startWidth + moveEvent.clientX - startX, 220, maxWidth));
      });
    },
    [selectedWorktreeId, sidebarWidth],
  );

  const handleWorktreeRemovalReady = useCallback(
    (worktreeId: string, force: boolean): void => {
      setRemovalTargetId((prev) => (prev === worktreeId ? null : prev));
      setRemovingWorktreeIds((prev) => new Set(prev).add(worktreeId));

      void invoke("worktree:executeRemoval", worktreeId, force)
        .then((result) => {
          if (!result.ok) {
            void refreshRepos();
            return;
          }
          showReposUntilRefreshed((current) =>
            current.map((repo) => ({
              ...repo,
              taskWorktrees: repo.taskWorktrees.filter(
                (worktree) => worktree.worktreeId !== worktreeId,
              ),
            })),
          )();
          setSelection((prev) => (prev === worktreeId ? null : prev));
        })
        .catch((error) => {
          console.error("Failed to remove worktree.", error);
          void refreshRepos();
        })
        .finally(() => {
          setRemovingWorktreeIds((prev) => {
            const next = new Set(prev);
            next.delete(worktreeId);
            return next;
          });
        });
    },
    [refreshRepos, showReposUntilRefreshed],
  );

  const handleReorderRepos = useCallback(
    (repoIds: string[]): void => {
      const settle = showReposUntilRefreshed((current) => sortReposByIds(current, repoIds));
      invoke("repos:reorder", repoIds)
        .then(settle)
        .catch((error) => {
          // 書き込みは main が error center に残す。ここでは一覧を実態に戻すだけ。
          console.error("Failed to reorder repos.", error);
          settle();
        });
    },
    [showReposUntilRefreshed],
  );

  const handleReorderWorktrees = useCallback(
    (repoId: string, worktreePaths: string[]): void => {
      const settle = showReposUntilRefreshed((current) =>
        sortTaskWorktreesByPaths(current, repoId, worktreePaths),
      );
      // ドラッグ中に worktree が増減していた場合、並びは書かれない。どちらでも読み直した一覧に戻す。
      invoke("worktrees:reorder", repoId, worktreePaths)
        .then(settle)
        .catch((error) => {
          // 書き込みの失敗は main が error center に残す。ここでは一覧を実態に戻すだけ。
          console.error("Failed to reorder worktrees.", error);
          settle();
        });
    },
    [showReposUntilRefreshed],
  );

  const handleCreateWorktree = useCallback(
    async (mode: CreateWorktreeMode, branchName: string): Promise<void> => {
      if (!worktreeTarget) {
        return;
      }

      const repoPath = worktreeTarget;
      const requestId = ++worktreeCreateRequestRef.current;
      setWorktreeError(null);
      const result =
        mode === "from-origin"
          ? await invoke("worktree:createFromRemoteBranch", repoPath, branchName)
          : await invoke("worktree:create", repoPath, branchName);
      // fetch 中にモーダルを閉じて開き直せるため、その後に届いた古い結果は反映しない。
      // 作成が成功していれば worktree watcher の push で一覧に現れ、失敗は error center に残る。
      if (worktreeCreateRequestRef.current !== requestId) {
        return;
      }
      if (!result.ok) {
        setWorktreeError(result.error.detail ?? result.error.message);
        return;
      }

      const createdWorktreeId = result.data.worktreeId;
      setJustCreatedWorktreeId(createdWorktreeId);
      selectWorktree(createdWorktreeId);
      setWorktreeTarget(null);
      void refreshRepos().finally(() => {
        setJustCreatedWorktreeId((prev) => (prev === createdWorktreeId ? null : prev));
      });
    },
    [refreshRepos, selectWorktree, worktreeTarget],
  );

  const errorCount = errorNotices.filter((notice) => notice.severity === "error").length;
  const warningCount = errorNotices.length - errorCount;

  return (
    <div className="app" ref={appRef}>
      <aside className="sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth }}>
        <div className="sidebar-section">
          <div className="sidebar-header">
            <h2>Repos</h2>
          </div>
          <RepoList
            repos={repos}
            selectedWorktreeId={selectedWorktreeId}
            removingWorktreeIds={removingWorktreeIds}
            onCreateWorktree={(repoPath) => {
              setWorktreeError(null);
              setWorktreeTarget(repoPath);
            }}
            onSelectWorktree={(worktree) => selectWorktree(worktree.worktreeId)}
            onRequestRemoveWorktree={setRemovalTargetId}
            onReorderRepos={handleReorderRepos}
            onReorderWorktrees={handleReorderWorktrees}
          />
        </div>
        <ProviderPlanUsageRows usages={planUsages} />
        <YuruUpdateRow />
        <button
          type="button"
          className={`sidebar-footer-row sidebar-errors-row${errorCount > 0 ? " has-errors" : ""}`}
          onClick={() => setIsErrorLogOpen(true)}
        >
          <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
          <span>Errors</span>
          <span className="sidebar-errors-badges">
            {errorCount > 0 && <span className="error-count-badge">{errorCount}</span>}
            {warningCount > 0 && <span className="error-count-badge warning">{warningCount}</span>}
          </span>
        </button>
      </aside>
      <div
        className="pane-resize-handle vertical"
        onMouseDown={handleSidebarResizeStart}
        aria-hidden="true"
      />
      {keepAliveWorktrees.map(({ repo, worktree }) => (
        <Activity
          key={worktree.worktreeId}
          mode={worktree.worktreeId === selectedWorktreeId ? "visible" : "hidden"}
        >
          <WorktreeView
            appRef={appRef}
            providers={availableProviders}
            rateLimitStops={rateLimitStops}
            repo={repo}
            sidebarWidth={sidebarWidth}
            worktree={worktree}
            onError={setToastError}
          />
        </Activity>
      ))}
      {!selectedWorktreeId && <SessionPlaceholder />}
      {worktreeTarget && (
        <CreateWorktreeModal
          onSubmit={handleCreateWorktree}
          onChange={() => setWorktreeError(null)}
          onCancel={() => {
            worktreeCreateRequestRef.current++;
            setWorktreeError(null);
            setWorktreeTarget(null);
          }}
          error={worktreeError}
        />
      )}
      {removalTarget && (
        <WorktreeRemovalDialog
          worktree={removalTarget}
          topOffset={120}
          onClose={() => setRemovalTargetId(null)}
          onReady={handleWorktreeRemovalReady}
        />
      )}
      {isErrorLogOpen && (
        <ErrorLogModal notices={errorNotices} onClose={() => setIsErrorLogOpen(false)} />
      )}
      {toastError && <AppErrorToast error={toastError} onDismiss={dismissToast} />}
    </div>
  );
}

function SessionPlaceholder() {
  return (
    <main className="terminal-container">
      <EmptyState>Select a worktree</EmptyState>
    </main>
  );
}
