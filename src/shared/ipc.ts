import type { Bookmark } from "./bookmarks.js";
import type { GitDiffScope } from "./changes.js";
import type { AppError, AppErrorNotice } from "./errors.js";
import type { FileTreeNode, PathTarget } from "./files.js";
import type { CommitPullRequest } from "./github.js";
import type {
  GitBlame,
  GitDiffDocument,
  HtmlPreviewGrant,
  PdfPreviewOutcome,
  PreviewDiffDocument,
} from "./preview.js";
import type { WorktreeGitState } from "./review.js";
import type { CodeSearchResult } from "./search.js";
import type {
  SessionProvider,
  SuggestedSessionListItem,
  TerminalRuntimeId,
  WorktreeSessionSelection,
} from "./sessions.js";
import type { YuruUpdateState } from "./yuru-update.js";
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

// main と renderer の間の IPC の契約。キーが channel 名。
// command は renderer から main への要求で、main の返事を待つ。
export interface Commands {
  // repo と worktree の顔ぶれ・並び・Git の位置だけ。session や PR は含まない。
  "metadata:listRepos": { args: []; result: RepoListItem[] };
  // 更新のための再起動が止めてしまう作業があるか。動いている terminal runtime から判定する。
  "worktreeSession:hasWorking": { args: []; result: boolean };
  // 並び替え後の全 repo ID。渡した順がそのまま保存される。
  "repos:reorder": { args: [repoIds: string[]]; result: void };
  // 並び替え後の、その repo の全 task worktree path。今ある worktree と食い違えば保存しない。
  "worktrees:reorder": { args: [repoId: string, worktreePaths: string[]]; result: Result<void> };
  // 並び替え後の、その worktree の全 primary session の key。今ある session と食い違えば
  // 保存しない。
  "worktreeSession:reorderPrimary": {
    args: [worktreeId: string, agentSessionKeys: string[]];
    result: Result<void>;
  };
  "rateLimitStops:setContinue": {
    args: [terminalRuntimeId: TerminalRuntimeId, continueWhenReset: boolean];
    result: void;
  };
  // 前半を走らせる。ready から呼ぶと、もう一度最新を取り直して build し直す。
  "yuruUpdate:start": { args: []; result: void };
  // 後半へ進む。Yuru が終了し、差し替えの後に新しい Yuru が立ち上がる。
  "yuruUpdate:restart": { args: []; result: void };
  "errors:dismiss": { args: [id: string]; result: void };
  // 値の購読を始める・やめる。
  "live:subscribe": {
    args: [subscriptionId: string, topic: TopicName, params: unknown[]];
    result: void;
  };
  "live:unsubscribe": { args: [subscriptionId: string]; result: void };
  // 購読している値を今すぐ読み直す。読み直した値が届いてから返る。
  "live:refresh": { args: [subscriptionId: string]; result: void };
  "errors:clear": { args: []; result: void };
  "worktreeSession:resumePrimary": {
    args: [worktreeId: string, agentSessionKey: string];
    result: Result<WorktreeSessionSelection>;
  };
  "worktreeSession:resumeSuggested": {
    args: [worktreeId: string, agentSessionKey: string];
    result: Result<WorktreeSessionSelection>;
  };
  "worktreeSession:detachPrimary": {
    args: [worktreeId: string, agentSessionKey: string];
    result: Result<void>;
  };
  "worktreeSession:create": {
    args: [worktreeId: string, provider: SessionProvider];
    result: Result<WorktreeSessionSelection>;
  };
  "worktreeTerminal:open": { args: [worktreeId: string]; result: Result<WorktreeSessionSelection> };
  "terminalRuntime:kill": { args: [terminalRuntimeId: TerminalRuntimeId]; result: void };
  "worktree:create": {
    args: [repoPath: string, branchName: string];
    result: Result<CreatedTaskWorktree>;
  };
  "worktree:createFromRemoteBranch": {
    args: [repoPath: string, branchName: string];
    result: Result<CreatedTaskWorktree>;
  };
  "worktree:prepareRemoval": {
    args: [worktreeId: string, force: boolean, processesToStop?: WorktreeProcessRef[]];
    result: Result<WorktreeRemovalPreparationOutcome>;
  };
  "worktree:executeRemoval": { args: [worktreeId: string, force: boolean]; result: Result<void> };
  "shell:openExternal": { args: [url: string]; result: void };
  // 右ペインのファイル名の右クリックメニュー。パスのコピーと、OS のファイルマネージャーでの表示を出す。
  // filePath は worktree 内なら worktree 基準の相対パス、外なら絶対パス (外は相対パスのコピーを出さない)。
  "contextMenu:filePath": { args: [worktreeId: string, filePath: string]; result: void };
  "git:setFileReviewed": {
    args: [worktreeId: string, path: string, scope: GitDiffScope | undefined, reviewed: boolean];
    result: Result<void>;
  };
  "git:diffDocument": {
    args: [worktreeId: string, filePath: string, scope?: GitDiffScope];
    result: Result<GitDiffDocument | null>;
  };
  // 差分の表示側の内容に対する blame。worktree 外のファイルや、表示側にファイルが無いときは null。
  "git:blame": {
    args: [worktreeId: string, filePath: string, scope?: GitDiffScope];
    result: Result<GitBlame | null>;
  };
  "git:commitMessage": { args: [worktreeId: string, oid: string]; result: Result<string | null> };
  // その commit に紐づく PR。GitHub に問い合わせられないとき (gh が無い・未認証・GitHub の
  // repository でない・通信失敗) は null。
  "github:commitPullRequests": {
    args: [worktreeId: string, oid: string];
    result: Result<CommitPullRequest[] | null>;
  };
  "htmlPreview:create": {
    args: [worktreeId: string, filePath: string, content: string];
    result: Result<HtmlPreviewGrant>;
  };
  "htmlPreview:release": { args: [grantId: string]; result: void };
  "pdfPreview:create": {
    args: [worktreeId: string, filePath: string, scope?: GitDiffScope];
    result: Result<PdfPreviewOutcome>;
  };
  "pdfPreview:release": { args: [grantId: string]; result: void };
  // 絶対パス rootPath の下の、relativePath のディレクトリ 1 段ぶん。ディレクトリが無ければ null
  // (表示中に消えるのは普通に起こる)。
  "files:list": {
    args: [rootPath: string, relativePath: string];
    result: Result<FileTreeNode[] | null>;
  };
  "files:listAll": { args: [worktreeId: string]; result: Result<string[]> };
  // Cmd+P で開いたときの初期候補。新しく開いた順の相対パス。
  "files:listRecent": { args: [worktreeId: string]; result: Result<string[]> };
  "files:recordRecent": { args: [worktreeId: string, filePath: string]; result: void };
  // ターミナルのパスリンクの解決。相対パスは worktree 基準。開けなければ null。
  "files:resolvePathTarget": {
    args: [worktreeId: string, targetPath: string];
    result: PathTarget | null;
  };
  "files:readWorktree": {
    args: [worktreeId: string, filePath: string];
    result: Result<string | null>;
  };
  "files:write": {
    args: [worktreeId: string, filePath: string, content: string];
    result: Result<void>;
  };
  // Files のツリーの監視。rootPath の監視を、その下の relativePaths のディレクトリに置き換える。
  // 空ならそのルートの監視をやめる。
  "files:syncWatchTargets": { args: [rootPath: string, relativePaths: string[]]; result: void };
  "search:code": { args: [worktreeId: string, query: string]; result: Result<CodeSearchResult> };
  "search:cancelCode": { args: [worktreeId: string]; result: void };
  "bookmarks:add": { args: [worktreeId: string, url: string]; result: Result<void> };
  // クリップボードから貼り付けた画像。dataUrl は FileReader が作る data:image/…;base64,… 形式。
  "bookmarks:addImage": { args: [worktreeId: string, dataUrl: string]; result: Result<void> };
  "bookmarks:remove": { args: [worktreeId: string, url: string]; result: Result<void> };
  "bookmarks:rename": {
    args: [worktreeId: string, url: string, title: string];
    result: Result<void>;
  };
  "pty:attach": { args: [terminalRuntimeId: TerminalRuntimeId]; result: string };
  "pty:ready": { args: [terminalRuntimeId: TerminalRuntimeId]; result: void };
  "pty:detach": { args: [terminalRuntimeId: TerminalRuntimeId]; result: void };
}

// renderer から main への、返事を待たない通知。
export interface Messages {
  "errors:reportRenderer": [message: string, detail?: string];
  "pty:write": [terminalRuntimeId: TerminalRuntimeId, data: Uint8Array];
  "pty:resize": [terminalRuntimeId: TerminalRuntimeId, cols: number, rows: number];
  // HTML プレビューの iframe から、利用者が押したリンクを外部で開くよう頼む。
  "htmlPreview:openExternal": [url: string];
  // 画面にフォーカスがあるか、見えているか。returned は、フォーカスが戻ったか見え方が変わったとき。
  "live:windowState": [focused: boolean, visible: boolean, returned: boolean];
}

// main から renderer への通知。
export interface Events {
  "repos:changed": [];
  "terminalRuntime:exited": [terminalRuntimeId: TerminalRuntimeId];
  // 監視中のディレクトリの中身が変わった。rootPath は監視のルート、relativePath はそこからの相対パス。
  "files:changed": [rootPath: string, relativePath: string];
  "pty:data": [terminalRuntimeId: TerminalRuntimeId, data: string];
  // 購読している値が変わった。subscriptionId は購読を始めたときに renderer が決めたもの。
  "live:value": [subscriptionId: string, value: unknown];
}

// main が持つ値の購読。購読を始めると今の値が届き、以後は変わったときだけ届く。
// 何をいつ取り直すかは main が決める。
export interface Topics {
  // エラーログ。
  errors: { params: []; value: AppErrorNotice[] };
  // プランの利用状況。この配列に居る provider がインストール済みの provider でもある。
  "usage:planUsages": { params: []; value: ProviderPlanUsage[] };
  // rate limit で止まっている session。
  "usage:rateLimitStops": { params: []; value: RateLimitStop[] };
  // Yuru 自身の更新の進み具合。
  "yuruUpdate:state": { params: []; value: YuruUpdateState };
  // worktree のブックマーク。
  bookmarks: { params: [worktreeId: string]; value: Result<Bookmark[]> };
  // worktree 1 件ぶんの表示状態 (primary session、生きている runtime、PR バッジ)。
  "worktree:detail": { params: [worktreeId: string]; value: WorktreeDetail };
  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
  // 走査が必要なので、一覧にも worktree の表示状態にも含めない。走査は primarySessionKeys
  // (今の primary session の key を改行でつないだもの) が変わったときだけ行う。worktreeId が
  // null なら何も提案しない。
  "worktreeSession:suggested": {
    params: [worktreeId: string | null, primarySessionKeys: string];
    value: SuggestedSessionListItem[];
  };
  // テキストの差分のプレビュー。scope は Changes pane から選んだときだけ入り、null は
  // HEAD ↔ 作業ツリーの合算。follow なら、表示している間は中身の変化を追いかける。
  "preview:diffDocument": {
    params: [worktreeId: string, filePath: string, scope: GitDiffScope | null, follow: boolean];
    value: Result<GitDiffDocument | null>;
  };
  // 画像・音声・動画・PDF のプレビュー。開けない path は null。中身は含まない。
  "preview:mediaDocument": {
    params: [worktreeId: string, filePath: string, scope: GitDiffScope | null, follow: boolean];
    value: Result<PreviewDiffDocument | null>;
  };
  // worktree の Changes とレビューの表示に要る git の状態。
  "review:gitState": { params: [worktreeId: string]; value: WorktreeGitState };
}

export type CommandName = keyof Commands;
export type CommandArgs<K extends CommandName> = Commands[K]["args"];
export type CommandResult<K extends CommandName> = Commands[K]["result"];
// command 1 つを処理する関数の形。誰から届いたかは受け取らない。
export type CommandHandler<K extends CommandName> = (
  ...args: CommandArgs<K>
) => CommandResult<K> | Promise<CommandResult<K>>;
export type MessageName = keyof Messages;
export type EventName = keyof Events;
export type TopicName = keyof Topics;
export type TopicParams<K extends TopicName> = Topics[K]["params"];
export type TopicValue<K extends TopicName> = Topics[K]["value"];

// preload が renderer に出す橋。command ごとの関数は持たない。
export interface YuruBridge {
  invoke<K extends CommandName>(name: K, ...args: CommandArgs<K>): Promise<CommandResult<K>>;
  send<K extends MessageName>(name: K, ...args: Messages[K]): void;
  on<K extends EventName>(name: K, listener: (...args: Events[K]) => void): () => void;
}
