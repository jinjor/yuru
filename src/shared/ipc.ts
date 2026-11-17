import type { Bookmark } from "./bookmarks.js";
import type { GitDiffScope, GitPathState } from "./changes.js";
import type { AppError, AppErrorNotice } from "./errors.js";
import type { FileTreeNode, PathTarget } from "./files.js";
import type { CommitPullRequest } from "./github.js";
import type {
  GitBlame,
  GitDiffDocument,
  HtmlPreviewGrant,
  PdfPreviewGrant,
  PreviewDiffDocument,
} from "./preview.js";
import type { GitReviewState } from "./review.js";
import type { CodeSearchResult } from "./search.js";
import type {
  SessionProvider,
  SuggestedSessionListItem,
  TerminalRuntimeId,
  WorktreeSessionSelection,
} from "./sessions.js";
import type { YuruUpdateState } from "./update.js";
import type { ProviderPlanUsage, RateLimitStop } from "./usage.js";
import type {
  CreatedTaskWorktree,
  RepoListItem,
  WorktreeDetail,
  WorktreeProcessRef,
  WorktreeRemovalPreparationOutcome,
} from "./worktrees.js";

export type Result<T> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: AppError;
    };

export interface ElectronAPI {
  // repo と worktree の顔ぶれ・並び・Git の位置だけ。session や PR は含まない。
  getRepos: () => Promise<RepoListItem[]>;
  // worktree 1 件ぶんの表示状態。購読を始める前の分を取りこぼさないための初期値で、
  // 以降は onWorktreeDetailChanged の push で置き換える。
  getWorktreeDetail: (worktreeId: string) => Promise<WorktreeDetail>;
  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
  // 走査が必要なので、一覧にも worktree の表示状態にも含めず、必要になった時だけ取りに行く。
  getSuggestedSessions: (worktreeId: string) => Promise<SuggestedSessionListItem[]>;
  // 更新のための再起動が止めてしまう作業があるか。動いている terminal runtime から判定する。
  hasWorkingSession: () => Promise<boolean>;
  // 並び替え後の全 repo ID。渡した順がそのまま保存される。
  reorderRepos: (repoIds: string[]) => Promise<void>;
  // 並び替え後の、その repo の全 task worktree path。今ある worktree と食い違えば保存しない。
  reorderWorktrees: (repoId: string, worktreePaths: string[]) => Promise<Result<void>>;
  // 並び替え後の、その worktree の全 primary session の key。今ある session と食い違えば
  // 保存しない。
  reorderPrimarySessions: (worktreeId: string, agentSessionKeys: string[]) => Promise<Result<void>>;
  // 購読を始める前の分を取りこぼさないための初期値。以降は push で置き換える。
  getProviderPlanUsage: () => Promise<ProviderPlanUsage[]>;
  getRateLimitStops: () => Promise<RateLimitStop[]>;
  setContinueWhenRateLimitResets: (
    terminalRuntimeId: TerminalRuntimeId,
    continueWhenReset: boolean,
  ) => Promise<void>;
  getYuruUpdateState: () => Promise<YuruUpdateState>;
  // 前半を走らせる。ready から呼ぶと、もう一度最新を取り直して build し直す。
  startYuruUpdate: () => Promise<void>;
  // 後半へ進む。Yuru が終了し、差し替えの後に新しい Yuru が立ち上がる。
  restartForYuruUpdate: () => Promise<void>;
  getErrors: () => Promise<AppErrorNotice[]>;
  dismissError: (id: string) => Promise<void>;
  clearErrors: () => Promise<void>;
  reportRendererError: (message: string, detail?: string) => void;
  resumePrimarySession: (
    worktreeId: string,
    agentSessionKey: string,
  ) => Promise<Result<WorktreeSessionSelection>>;
  resumeSuggestedSession: (
    worktreeId: string,
    agentSessionKey: string,
  ) => Promise<Result<WorktreeSessionSelection>>;
  detachPrimarySession: (worktreeId: string, agentSessionKey: string) => Promise<Result<void>>;
  createSessionForWorktree: (
    worktreeId: string,
    provider: SessionProvider,
  ) => Promise<Result<WorktreeSessionSelection>>;
  openWorktreeTerminal: (worktreeId: string) => Promise<Result<WorktreeSessionSelection>>;
  killTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId) => Promise<void>;
  createTaskWorktree: (
    repoPath: string,
    branchName: string,
  ) => Promise<Result<CreatedTaskWorktree>>;
  createTaskWorktreeFromRemoteBranch: (
    repoPath: string,
    branchName: string,
  ) => Promise<Result<CreatedTaskWorktree>>;
  prepareWorktreeRemoval: (
    worktreeId: string,
    force: boolean,
    processesToStop?: WorktreeProcessRef[],
  ) => Promise<Result<WorktreeRemovalPreparationOutcome>>;
  executeWorktreeRemoval: (worktreeId: string, force: boolean) => Promise<Result<void>>;
  openExternal: (url: string) => Promise<void>;
  // 右ペインのファイル名の右クリックメニュー。パスのコピーと、OS のファイルマネージャーでの表示を出す。
  // filePath は worktree 内なら worktree 基準の相対パス、外なら絶対パス (外は相対パスのコピーを出さない)。
  showFilePathContextMenu: (worktreeId: string, filePath: string) => Promise<void>;
  getGitPathStates: (worktreeId: string) => Promise<Result<GitPathState[]>>;
  getReviewState: (worktreeId: string) => Promise<Result<GitReviewState | null>>;
  // HEAD の commit の OID。commit がまだ無い repo では null。
  getGitHeadSha: (worktreeId: string) => Promise<Result<string | null>>;
  setFileReviewed: (
    worktreeId: string,
    path: string,
    scope: GitDiffScope | undefined,
    reviewed: boolean,
  ) => Promise<Result<void>>;
  getGitDiffDocument: (
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ) => Promise<Result<GitDiffDocument | null>>;
  // 差分の表示側の内容に対する blame。worktree 外のファイルや、表示側にファイルが無いときは null。
  getGitBlame: (
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ) => Promise<Result<GitBlame | null>>;
  getGitCommitMessage: (worktreeId: string, oid: string) => Promise<Result<string | null>>;
  // その commit に紐づく PR。GitHub に問い合わせられないとき (gh が無い・未認証・GitHub の
  // repository でない・通信失敗) は null。
  getCommitPullRequests: (
    worktreeId: string,
    oid: string,
  ) => Promise<Result<CommitPullRequest[] | null>>;
  // 画像・音声・動画のプレビュー用。開けない path は null。中身は含まない。
  getPreviewDiffDocument: (
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ) => Promise<Result<PreviewDiffDocument | null>>;
  createHtmlPreview: (
    worktreeId: string,
    filePath: string,
    content: string,
  ) => Promise<Result<HtmlPreviewGrant>>;
  releaseHtmlPreview: (grantId: string) => Promise<void>;
  createPdfPreview: (
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ) => Promise<Result<PdfPreviewGrant | null>>;
  releasePdfPreview: (grantId: string) => Promise<void>;
  // 絶対パス rootPath の下の、relativePath のディレクトリ 1 段ぶん。ディレクトリが無ければ null
  // (表示中に消えるのは普通に起こる)。
  listFiles: (rootPath: string, relativePath: string) => Promise<Result<FileTreeNode[] | null>>;
  listAllFiles: (worktreeId: string) => Promise<Result<string[]>>;
  // Cmd+P で開いたときの初期候補。新しく開いた順の相対パス。
  listRecentFiles: (worktreeId: string) => Promise<Result<string[]>>;
  recordRecentFile: (worktreeId: string, filePath: string) => Promise<void>;
  // ターミナルのパスリンクの解決。相対パスは worktree 基準。開けなければ null。
  resolvePathTarget: (worktreeId: string, targetPath: string) => Promise<PathTarget | null>;
  readWorktreeFile: (worktreeId: string, filePath: string) => Promise<Result<string | null>>;
  writeFile: (worktreeId: string, filePath: string, content: string) => Promise<Result<void>>;
  // Files のツリーの監視。rootPath の監視を、その下の relativePaths のディレクトリに置き換える。
  // 空ならそのルートの監視をやめる。
  syncFileWatchTargets: (rootPath: string, relativePaths: string[]) => Promise<void>;
  searchCode: (worktreeId: string, query: string) => Promise<Result<CodeSearchResult>>;
  cancelCodeSearch: (worktreeId: string) => Promise<void>;
  getBookmarks: (worktreeId: string) => Promise<Result<Bookmark[]>>;
  addBookmark: (worktreeId: string, url: string) => Promise<Result<void>>;
  // クリップボードから貼り付けた画像。dataUrl は FileReader が作る data:image/…;base64,… 形式。
  addImageBookmark: (worktreeId: string, dataUrl: string) => Promise<Result<void>>;
  removeBookmark: (worktreeId: string, url: string) => Promise<Result<void>>;
  renameBookmark: (worktreeId: string, url: string, title: string) => Promise<Result<void>>;
  onYuruUpdateStateChanged: (callback: (state: YuruUpdateState) => void) => () => void;
  onErrorNoticesChanged: (callback: (notices: AppErrorNotice[]) => void) => () => void;
  onRepoListChanged: (callback: () => void) => () => void;
  onTerminalRuntimeExited: (callback: (terminalRuntimeId: TerminalRuntimeId) => void) => () => void;
  // 変わった worktree 1 件ぶんの表示状態。購読側は自分の worktreeId のものだけを見る。
  onWorktreeDetailChanged: (callback: (detail: WorktreeDetail) => void) => () => void;
  // プランの利用状況。この配列に居る provider がインストール済みの provider でもある。
  onProviderPlanUsageChanged: (callback: (usages: ProviderPlanUsage[]) => void) => () => void;
  onRateLimitStopsChanged: (callback: (stops: RateLimitStop[]) => void) => () => void;
  // 監視中のディレクトリの中身が変わった。rootPath は監視のルート、relativePath はそこからの相対パス。
  onFileTreeChanged: (callback: (rootPath: string, relativePath: string) => void) => () => void;
  onBookmarksChanged: (callback: (worktreeId: string) => void) => () => void;
  attachPty: (terminalRuntimeId: TerminalRuntimeId) => Promise<string>;
  readyPty: (terminalRuntimeId: TerminalRuntimeId) => Promise<void>;
  detachPty: (terminalRuntimeId: TerminalRuntimeId) => Promise<void>;
  ptyWrite: (terminalRuntimeId: TerminalRuntimeId, data: Uint8Array) => void;
  ptyResize: (terminalRuntimeId: TerminalRuntimeId, cols: number, rows: number) => void;
  onPtyData: (callback: (terminalRuntimeId: TerminalRuntimeId, data: string) => void) => () => void;
}
