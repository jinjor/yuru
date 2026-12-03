import Type, { type Static, type TSchema } from "typebox";
import {
  bookmarksInvokeArgs,
  bookmarksTopicParams,
  type BookmarksInvokes,
  type BookmarksTopics,
} from "./bookmarks.js";
import {
  changesInvokeArgs,
  changesTopicParams,
  type ChangesInvokes,
  type ChangesTopics,
} from "./changes.js";
import { codeSearchInvokeArgs, type CodeSearchInvokes } from "./code-search.js";
import {
  errorsInvokeArgs,
  errorsSendArgs,
  errorsTopicParams,
  type ErrorsInvokes,
  type ErrorsTopics,
} from "./errors.js";
import { externalUrlInvokeArgs, type ExternalUrlInvokes } from "./external-url.js";
import { gitHubInvokeArgs, type GitHubInvokes } from "./github.js";
import {
  previewInvokeArgs,
  previewSendArgs,
  previewTopicParams,
  type PreviewInvokes,
  type PreviewTopics,
} from "./preview.js";
import { reposInvokeArgs, type ReposInvokes } from "./repos.js";
import {
  sessionsInvokeArgs,
  sessionsSendArgs,
  sessionsTopicParams,
  type SessionsEvents,
  type SessionsInvokes,
  type SessionsTopics,
} from "./sessions.js";
import { usageTopicParams, type UsageTopics } from "./usage.js";
import {
  worktreeFilesInvokeArgs,
  worktreeFilesTopicParams,
  type WorktreeFilesInvokes,
  type WorktreeFilesTopics,
} from "./worktree-files.js";
import {
  worktreesInvokeArgs,
  worktreesTopicParams,
  type WorktreesInvokes,
  type WorktreesTopics,
} from "./worktrees.js";
import {
  yuruUpdateInvokeArgs,
  yuruUpdateTopicParams,
  type YuruUpdateInvokes,
  type YuruUpdateTopics,
} from "./yuru-update.js";

// main と renderer の間の IPC の契約。キーが channel 名。各 service の契約は
// shared/<service>.ts に書き、ここでは 1 つにまとめる。どの service のものでもない、購読の
// 配管と画面の通知だけをここに書く。

const SubscriptionId = Type.String();

// invoke は renderer から main への要求で、main の返事を待つ。ここには返事の型を書き、
// 引数は invokeArgs にスキーマとして書く。
interface Invokes
  extends
    BookmarksInvokes,
    ChangesInvokes,
    CodeSearchInvokes,
    ErrorsInvokes,
    ExternalUrlInvokes,
    GitHubInvokes,
    PreviewInvokes,
    ReposInvokes,
    SessionsInvokes,
    WorktreeFilesInvokes,
    WorktreesInvokes,
    YuruUpdateInvokes {
  // 値の購読を始める・やめる。
  "live:subscribe": { result: void };
  "live:unsubscribe": { result: void };
}

// main が持つ値の購読。購読を始めると今の値が届き、以後は変わったときだけ届く。
// 何をいつ取り直すかは main が決める。
interface Topics
  extends
    BookmarksTopics,
    ChangesTopics,
    ErrorsTopics,
    PreviewTopics,
    SessionsTopics,
    UsageTopics,
    WorktreeFilesTopics,
    WorktreesTopics,
    YuruUpdateTopics {}

// 購読するときに渡す値のスキーマ。
export const topicParams = {
  ...bookmarksTopicParams,
  ...changesTopicParams,
  ...errorsTopicParams,
  ...previewTopicParams,
  ...sessionsTopicParams,
  ...usageTopicParams,
  ...worktreeFilesTopicParams,
  ...worktreesTopicParams,
  ...yuruUpdateTopicParams,
} satisfies { [K in keyof Topics]: TSchema };

const TopicName = Type.KeyOf(Type.Object(topicParams));

// invoke の引数のスキーマ。main は受け取った引数をこれで検証してから処理に渡す。
export const invokeArgs = {
  ...bookmarksInvokeArgs,
  ...changesInvokeArgs,
  ...codeSearchInvokeArgs,
  ...errorsInvokeArgs,
  ...externalUrlInvokeArgs,
  ...gitHubInvokeArgs,
  ...previewInvokeArgs,
  ...reposInvokeArgs,
  ...sessionsInvokeArgs,
  ...worktreeFilesInvokeArgs,
  ...worktreesInvokeArgs,
  ...yuruUpdateInvokeArgs,
  "live:subscribe": Type.Tuple([SubscriptionId, TopicName, Type.Array(Type.Unknown())]),
  "live:unsubscribe": Type.Tuple([SubscriptionId]),
} satisfies { [K in keyof Invokes]: TSchema };

// renderer から main への、返事を待たない通知。キーが channel 名、値が引数のスキーマ。
export const sendArgs = {
  ...errorsSendArgs,
  ...previewSendArgs,
  ...sessionsSendArgs,
  // 画面が見えているか。macOS では、ほかのウィンドウに覆われたときも見えていない。
  "window:reportVisibility": Type.Tuple([Type.Boolean() /* visible */]),
};

// main から renderer への通知。
export interface Events extends SessionsEvents {
  // 購読している値が変わった。subscriptionId は購読を始めたときに renderer が決めたもの。
  "live:value": [subscriptionId: string, value: unknown];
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
