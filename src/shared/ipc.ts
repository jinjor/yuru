import type { Bookmark } from "./bookmarks.js";
import Type, { type Static, type TSchema } from "typebox";
import { GitDiffScope, type WorktreeGitState } from "./changes.js";
import type { AppErrorNotice } from "./errors.js";
import type { Result } from "./result.js";
import type { FileTreeNode, PathTarget } from "./worktree-files.js";
import type { GitHubPullRequest, PullRequestSummary } from "./github.js";
import type {
  GitBlame,
  GitDiffDocument,
  HtmlPreviewGrant,
  PdfPreviewOutcome,
  PreviewDiffDocument,
} from "./preview.js";
import type { CodeSearchResult } from "./code-search.js";
import {
  SessionProvider,
  TerminalRuntimeId,
  type SuggestedSessionListItem,
  type WorktreeDetail,
  type WorktreeSessionSelection,
} from "./sessions.js";
import type { YuruUpdateState } from "./yuru-update.js";
import type { ProviderPlanUsage, RateLimitStop } from "./usage.js";
import {
  BranchName,
  WorktreeProcessRef,
  type CreatedTaskWorktree,
  type RepoListItem,
  type WorktreeRemovalPreparationOutcome,
} from "./worktrees.js";

// 引数のスキーマに付ける名前。何を渡すかを読み取れるようにする。
const WorktreeId = Type.String();
const RepoId = Type.String();
const AgentSessionKey = Type.String();
const SubscriptionId = Type.String();
const GrantId = Type.String();
const Oid = Type.String();
const Url = Type.String();
const RepoPath = Type.String();
const WorktreePath = Type.String();
const AbsolutePath = Type.String();
const RelativePath = Type.String();
// worktree 内なら worktree 基準の相対パス、外なら絶対パス。
const FilePath = Type.String();
// pty に書き込むバイト列。JSON Schema にはバイト列の型が無いので、オブジェクトであることだけを確かめる。
const Bytes = Type.Unsafe<Uint8Array>({ type: "object" });

// main と renderer の間の IPC の契約。キーが channel 名。
// invoke は renderer から main への要求で、main の返事を待つ。ここには返事の型を書き、
// 引数は invokeArgs にスキーマとして書く。
interface Invokes {
  // 更新のための再起動が止めてしまう作業があるか。動いている terminal runtime から判定する。
  "worktreeSession:hasWorking": { result: boolean };
  // 並び替え後の全 repo ID。渡した順がそのまま保存される。
  "repos:reorder": { result: void };
  // 並び替え後の、その repo の全 task worktree path。今ある worktree と食い違えば保存しない。
  "worktrees:reorder": { result: Result<void> };
  // 並び替え後の、その worktree の全 primary session の key。今ある session と食い違えば
  // 保存しない。
  "worktreeSession:reorderPrimary": {
    result: Result<void>;
  };
  "rateLimitStops:setContinue": {
    result: void;
  };
  // 前半を走らせる。ready から呼ぶと、もう一度最新を取り直して build し直す。
  "yuruUpdate:start": { result: void };
  // 後半へ進む。Yuru が終了し、差し替えの後に新しい Yuru が立ち上がる。
  "yuruUpdate:restart": { result: void };
  "errors:dismiss": { result: void };
  // 値の購読を始める・やめる。
  "live:subscribe": {
    result: void;
  };
  "live:unsubscribe": { result: void };
  "errors:clear": { result: void };
  "worktreeSession:resumePrimary": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "worktreeSession:resumeSuggested": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "worktreeSession:detachPrimary": {
    result: Result<void>;
  };
  "worktreeSession:create": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "worktreeTerminal:open": {
    result: Result<WorktreeSessionSelection, { message: string; detail?: string }>;
  };
  "terminalRuntime:kill": { result: void };
  "worktree:create": {
    result: Result<CreatedTaskWorktree, { message: string; detail?: string }>;
  };
  "worktree:createFromRemoteBranch": {
    result: Result<CreatedTaskWorktree, { message: string; detail?: string }>;
  };
  "worktree:prepareRemoval": {
    result: Result<WorktreeRemovalPreparationOutcome>;
  };
  "worktree:executeRemoval": { result: Result<void> };
  // URL をブラウザなど OS の既定のアプリで開く。外部で開けないスキームは何もしない。
  "externalUrl:open": { result: void };
  "git:setFileReviewed": {
    result: Result<void>;
  };
  "git:diffDocument": {
    result: Result<GitDiffDocument | null>;
  };
  // 差分の表示側の内容に対する blame。worktree 外のファイルや、表示側にファイルが無いときは null。
  "git:blame": {
    result: Result<GitBlame | null>;
  };
  "git:commitMessage": { result: Result<string | null> };
  // その commit に紐づく PR。GitHub に問い合わせられないとき (gh が無い・未認証・GitHub の
  // repository でない・通信失敗) は null。
  "github:findPullRequestsContainingCommit": {
    result: Result<PullRequestSummary[] | null>;
  };
  "htmlPreview:create": {
    result: Result<HtmlPreviewGrant>;
  };
  "htmlPreview:release": { result: void };
  "pdfPreview:create": {
    result: Result<PdfPreviewOutcome>;
  };
  "pdfPreview:release": { result: void };
  "worktreeFiles:listAll": { result: Result<string[]> };
  // Cmd+P で開いたときの初期候補。新しく開いた順の相対パス。
  "worktreeFiles:listRecent": { result: Result<string[]> };
  "worktreeFiles:recordRecent": { result: void };
  // ターミナルのパスリンクの解決。相対パスは worktree 基準。開けなければ null。
  "worktreeFiles:resolvePathTarget": {
    result: PathTarget | null;
  };
  "worktreeFiles:read": {
    result: Result<string | null>;
  };
  // ディレクトリの今の中身を 1 回だけ読む。購読 (worktreeFiles:directory) の知らせを待たずに
  // 読みたいとき (作られたばかりのファイルを見せるときなど) に使う。
  "worktreeFiles:listDirectory": {
    result: Result<FileTreeNode[] | null>;
  };
  // 右ペインのファイル名の右クリックメニュー。パスのコピーと、OS のファイルマネージャーでの表示を出す。
  // filePath は worktree 内なら worktree 基準の相対パス、外なら絶対パス (外は相対パスのコピーを出さない)。
  "worktreeFiles:showPathMenu": { result: void };
  "worktreeFiles:write": {
    result: Result<void>;
  };
  "codeSearch:search": { result: Result<CodeSearchResult, { message: string; detail?: string }> };
  "codeSearch:cancel": { result: void };
  "bookmarks:add": { result: Result<void, { message: string; detail?: string }> };
  // クリップボードから貼り付けた画像。dataUrl は FileReader が作る data:image/…;base64,… 形式。
  "bookmarks:addImage": { result: Result<void, { message: string; detail?: string }> };
  "bookmarks:remove": { result: Result<void> };
  "bookmarks:rename": {
    result: Result<void, { message: string; detail?: string }>;
  };
  "pty:attach": { result: string };
  "pty:ready": { result: void };
  "pty:detach": { result: void };
}

// プレビューの購読の scope。null は HEAD ↔ 作業ツリーの合算。
const NullableScope = Type.Union([GitDiffScope, Type.Null()]);

// 購読するときに渡す値のスキーマ。
export const topicParams = {
  errors: Type.Tuple([]),
  "usage:planUsages": Type.Tuple([]),
  "sessions:rateLimitStops": Type.Tuple([]),
  "changes:gitState": Type.Tuple([WorktreeId]),
  "preview:diffDocument": Type.Tuple([WorktreeId, FilePath, NullableScope, Type.Boolean()]),
  "preview:mediaDocument": Type.Tuple([WorktreeId, FilePath, NullableScope, Type.Boolean()]),
  repos: Type.Tuple([]),
  "worktrees:pullRequest": Type.Tuple([WorktreeId]),
  "worktreeFiles:directory": Type.Tuple([AbsolutePath, RelativePath]),
  "yuruUpdate:state": Type.Tuple([]),
  bookmarks: Type.Tuple([WorktreeId]),
  "sessions:worktreeDetail": Type.Tuple([WorktreeId]),
  "sessions:suggested": Type.Tuple([
    Type.Union([WorktreeId, Type.Null()]),
    Type.String() /* primarySessionKeys */,
  ]),
} satisfies { [K in keyof Topics]: TSchema };

const TopicName = Type.KeyOf(Type.Object(topicParams));
const OptionalScope = Type.Optional(Type.Union([GitDiffScope, Type.Undefined()]));

// invoke の引数のスキーマ。main は受け取った引数をこれで検証してから処理に渡す。
export const invokeArgs = {
  "worktreeSession:hasWorking": Type.Tuple([]),
  "repos:reorder": Type.Tuple([Type.Array(RepoId)]),
  "worktrees:reorder": Type.Tuple([RepoId, Type.Array(WorktreePath)]),
  "worktreeSession:reorderPrimary": Type.Tuple([WorktreeId, Type.Array(AgentSessionKey)]),
  "rateLimitStops:setContinue": Type.Tuple([
    TerminalRuntimeId,
    Type.Boolean() /* continueWhenReset */,
  ]),
  "yuruUpdate:start": Type.Tuple([]),
  "yuruUpdate:restart": Type.Tuple([]),
  "errors:dismiss": Type.Tuple([Type.String() /* id */]),
  "live:subscribe": Type.Tuple([SubscriptionId, TopicName, Type.Array(Type.Unknown())]),
  "live:unsubscribe": Type.Tuple([SubscriptionId]),
  "errors:clear": Type.Tuple([]),
  "worktreeSession:resumePrimary": Type.Tuple([WorktreeId, AgentSessionKey]),
  "worktreeSession:resumeSuggested": Type.Tuple([WorktreeId, AgentSessionKey]),
  "worktreeSession:detachPrimary": Type.Tuple([WorktreeId, AgentSessionKey]),
  "worktreeSession:create": Type.Tuple([WorktreeId, SessionProvider]),
  "worktreeTerminal:open": Type.Tuple([WorktreeId]),
  "terminalRuntime:kill": Type.Tuple([TerminalRuntimeId]),
  "worktree:create": Type.Tuple([RepoPath, BranchName]),
  "worktree:createFromRemoteBranch": Type.Tuple([RepoPath, BranchName]),
  "worktree:prepareRemoval": Type.Tuple(
    [
      WorktreeId,
      Type.Boolean() /* force */,
      Type.Optional(Type.Union([Type.Array(WorktreeProcessRef), Type.Undefined()])),
    ],
    { minItems: 2 },
  ),
  "worktree:executeRemoval": Type.Tuple([WorktreeId, Type.Boolean() /* force */]),
  "externalUrl:open": Type.Tuple([Url]),
  "git:setFileReviewed": Type.Tuple([
    WorktreeId,
    FilePath,
    Type.Union([GitDiffScope, Type.Undefined()]),
    Type.Boolean() /* reviewed */,
  ]),
  "git:diffDocument": Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
  "git:blame": Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
  "git:commitMessage": Type.Tuple([WorktreeId, Oid]),
  "github:findPullRequestsContainingCommit": Type.Tuple([WorktreeId, Oid]),
  "htmlPreview:create": Type.Tuple([WorktreeId, FilePath, Type.String() /* content */]),
  "htmlPreview:release": Type.Tuple([GrantId]),
  "pdfPreview:create": Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
  "pdfPreview:release": Type.Tuple([GrantId]),
  "worktreeFiles:listAll": Type.Tuple([WorktreeId]),
  "worktreeFiles:listRecent": Type.Tuple([WorktreeId]),
  "worktreeFiles:recordRecent": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:resolvePathTarget": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:read": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:listDirectory": Type.Tuple([AbsolutePath, RelativePath]),
  "worktreeFiles:showPathMenu": Type.Tuple([WorktreeId, FilePath]),
  "worktreeFiles:write": Type.Tuple([WorktreeId, FilePath, Type.String() /* content */]),
  "codeSearch:search": Type.Tuple([WorktreeId, Type.String() /* query */]),
  "codeSearch:cancel": Type.Tuple([WorktreeId]),
  "bookmarks:add": Type.Tuple([WorktreeId, Url]),
  "bookmarks:addImage": Type.Tuple([WorktreeId, Type.String() /* dataUrl */]),
  "bookmarks:remove": Type.Tuple([WorktreeId, Url]),
  "bookmarks:rename": Type.Tuple([WorktreeId, Url, Type.String() /* title */]),
  "pty:attach": Type.Tuple([TerminalRuntimeId]),
  "pty:ready": Type.Tuple([TerminalRuntimeId]),
  "pty:detach": Type.Tuple([TerminalRuntimeId]),
} satisfies { [K in keyof Invokes]: TSchema };

// renderer から main への、返事を待たない通知。キーが channel 名、値が引数のスキーマ。
export const sendArgs = {
  "errors:reportRenderer": Type.Tuple(
    [Type.String() /* message */, Type.Optional(Type.Union([Type.String(), Type.Undefined()]))],
    { minItems: 1 },
  ),
  "pty:write": Type.Tuple([TerminalRuntimeId, Bytes]),
  "pty:resize": Type.Tuple([TerminalRuntimeId, Type.Number() /* cols */, Type.Number() /* rows */]),
  // HTML プレビューの iframe から、利用者が押したリンクを外部で開くよう頼む。
  "htmlPreview:openExternal": Type.Tuple([Url]),
  // 画面が見えているか。macOS では、ほかのウィンドウに覆われたときも見えていない。
  "window:reportVisibility": Type.Tuple([Type.Boolean() /* visible */]),
};

// main から renderer への通知。
export interface Events {
  "terminalRuntime:exited": [terminalRuntimeId: TerminalRuntimeId];
  "pty:data": [terminalRuntimeId: TerminalRuntimeId, data: string];
  // 購読している値が変わった。subscriptionId は購読を始めたときに renderer が決めたもの。
  "live:value": [subscriptionId: string, value: unknown];
}

// main が持つ値の購読。購読を始めると今の値が届き、以後は変わったときだけ届く。
// 何をいつ取り直すかは main が決める。
interface Topics {
  // エラーログ。
  errors: { value: AppErrorNotice[] };
  // プランの利用状況。この配列に居る provider がインストール済みの provider でもある。
  "usage:planUsages": { value: ProviderPlanUsage[] };
  // rate limit で止まっている session。
  "sessions:rateLimitStops": { value: RateLimitStop[] };
  // worktree の Changes とレビューの表示に要る git の状態。
  "changes:gitState": { value: WorktreeGitState };
  // テキストの差分のプレビュー。params は worktree、ファイル、scope、follow。scope は Changes
  // pane から選んだときだけ入り、null は HEAD ↔ 作業ツリーの合算。follow なら、表示している間は
  // 中身の変化を追いかける。
  "preview:diffDocument": { value: Result<GitDiffDocument | null> };
  // 画像・音声・動画・PDF のプレビュー。params はテキストの差分と同じ。開けない path は null。
  // 中身は含まない。
  "preview:mediaDocument": { value: Result<PreviewDiffDocument | null> };
  // repo と worktree の顔ぶれ・並び・Git の位置だけ。session や PR は含まない。
  repos: { value: RepoListItem[] };
  // worktree の branch の PR。null は「この branch に PR が無い」ことと「まだ GitHub から
  // 取れていない」ことの両方。どちらもバッジを出さないので区別しない。
  "worktrees:pullRequest": { value: GitHubPullRequest | null };
  // Files のツリーの、絶対パス rootPath の下の relativePath のディレクトリ 1 段ぶん。購読して
  // いる間は監視し、中身が変わると届く。ディレクトリが無ければ null (表示中に消えるのは普通に
  // 起こる)。
  "worktreeFiles:directory": { value: Result<FileTreeNode[] | null> };
  // Yuru 自身の更新の進み具合。
  "yuruUpdate:state": { value: YuruUpdateState };
  // worktree のブックマーク。
  bookmarks: { value: Result<Bookmark[]> };
  // worktree 1 件ぶんの session の表示状態 (primary session、生きている runtime)。
  "sessions:worktreeDetail": { value: WorktreeDetail };
  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
  // 走査が必要なので、一覧にも worktree の表示状態にも含めない。params は worktree と、今の
  // primary session の key を改行でつないだもの。走査はその顔ぶれが変わったときだけ行う。
  // worktree が null なら何も提案しない。
  "sessions:suggested": { value: SuggestedSessionListItem[] };
}

export type InvokeName = keyof Invokes;
export type InvokeArgs<K extends InvokeName> = Static<(typeof invokeArgs)[K]>;
export type InvokeResult<K extends InvokeName> = Invokes[K]["result"];
export type SendName = keyof typeof sendArgs;
export type SendArgs<K extends SendName> = Static<(typeof sendArgs)[K]>;
type IpcName = InvokeName | SendName;
// invoke か send 1 つを処理する関数の形。誰から届いたかは受け取らない。invoke なら返事を返し、
// send なら何も返さない。
export type IpcHandler<K extends IpcName> = K extends InvokeName
  ? (...args: InvokeArgs<K>) => InvokeResult<K> | Promise<InvokeResult<K>>
  : K extends SendName
    ? (...args: SendArgs<K>) => void
    : never;
export type EventName = keyof Events;
export type TopicName = keyof Topics;
export type TopicParams<K extends TopicName> = Static<(typeof topicParams)[K]>;
export type TopicValue<K extends TopicName> = Topics[K]["value"];
// 契約にあるすべての invoke と send に、処理を 1 つずつ割り当てる表。組み立て役が、漏れを
// 型の検査で見つけるのに使う。
export type IpcHandlers = { [K in IpcName]: IpcHandler<K> };
// topic ごとの、購読の引数と値の型。
export type TopicTypes = { [K in TopicName]: { params: TopicParams<K>; value: TopicValue<K> } };
// preload が renderer に出す橋。channel ごとの関数は持たない。
export interface YuruBridge {
  invoke<K extends InvokeName>(name: K, ...args: InvokeArgs<K>): Promise<InvokeResult<K>>;
  send<K extends SendName>(name: K, ...args: SendArgs<K>): void;
  on<K extends EventName>(name: K, listener: (...args: Events[K]) => void): () => void;
}
