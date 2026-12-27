import Type, { type Static, type TSchema } from "typebox";
import type { Result, UnexpectedError } from "./result.js";
import { agentsContract } from "./agents.js";
import { bookmarksContract } from "./bookmarks.js";
import { changesContract } from "./changes.js";
import { codeSearchContract } from "./code-search.js";
import { errorsContract } from "./errors.js";
import { externalUrlContract } from "./external-url.js";
import { layoutContract } from "./layout.js";
import { previewContract } from "./preview.js";
import { rateLimitContract } from "./rate-limit.js";
import { reposContract } from "./repos.js";
import { reviewContract } from "./review.js";
import { sessionsContract } from "./sessions.js";
import { planUsageContract } from "./plan-usage.js";
import { terminalRuntimesContract, type TerminalRuntimesEvents } from "./terminal-runtimes.js";
import { worktreeFilesContract } from "./worktree-files.js";
import { topicsContract } from "./topics.js";
import { worktreesContract } from "./worktrees.js";
import { yuruUpdateContract } from "./yuru-update.js";

// main と renderer の間の IPC の契約。キーが IPC 名。各 service の契約は
// shared/<service>.ts に書き、ここでは 1 つにまとめる。どの service のものでもない、購読の
// 配管と画面の通知だけをここに書く。
// args と params は、届いた値を検査するスキーマ。invoke の result と購読の value は、型を運ぶ
// だけのスキーマ (Type.Unsafe) で、検査には使わない。main は自分が送るものを検査しない。

const SubscriptionId = Type.String();
const Channel = Type.String();
const Visible = Type.Boolean();

// invoke は renderer から main への要求で、main の返事を待つ。
export const invokes = {
  ...agentsContract.invokes,
  ...bookmarksContract.invokes,
  ...codeSearchContract.invokes,
  ...errorsContract.invokes,
  ...externalUrlContract.invokes,
  ...layoutContract.invokes,
  ...previewContract.invokes,
  ...rateLimitContract.invokes,
  ...reposContract.invokes,
  ...reviewContract.invokes,
  ...sessionsContract.invokes,
  ...terminalRuntimesContract.invokes,
  ...topicsContract.invokes,
  ...worktreeFilesContract.invokes,
  ...worktreesContract.invokes,
  ...yuruUpdateContract.invokes,
  // 値の購読を始める・やめる。どの channel があるかは、購読の配管が確かめる。
  "live:subscribe": {
    args: Type.Tuple([SubscriptionId, Channel, Type.Array(Type.Unknown())]),
    result: Type.Unsafe<void>({}),
  },
  "live:unsubscribe": {
    args: Type.Tuple([SubscriptionId]),
    result: Type.Unsafe<void>({}),
  },
} satisfies Record<string, { args: TSchema; result: TSchema; error?: TSchema }>;

// renderer から main への、返事を待たない通知。
export const sends = {
  ...errorsContract.sends,
  ...previewContract.sends,
  ...terminalRuntimesContract.sends,
  // 画面が見えているか。macOS では、ほかのウィンドウに覆われたときも見えていない。
  "window:reportVisibility": {
    args: Type.Tuple([Visible]),
  },
} satisfies Record<string, { args: TSchema }>;

// main が持つ値の購読 (channel)。購読を始めると今の値が届き、以後は変わったときだけ届く。
// 何をいつ取り直すかは main が決める。
export const channels = {
  ...bookmarksContract.channels,
  ...changesContract.channels,
  ...errorsContract.channels,
  ...layoutContract.channels,
  ...previewContract.channels,
  ...rateLimitContract.channels,
  ...reviewContract.channels,
  ...sessionsContract.channels,
  ...planUsageContract.channels,
  ...topicsContract.channels,
  ...worktreeFilesContract.channels,
  ...worktreesContract.channels,
  ...yuruUpdateContract.channels,
} satisfies Record<string, { params: TSchema; value: TSchema }>;

// main から renderer への通知。検査しないので型だけを書く。
export interface Events extends TerminalRuntimesEvents {
  // 購読している値が変わった。subscriptionId は購読を始めたときに renderer が決めたもの。
  "live:value": [subscriptionId: string, value: unknown];
  // 購読している値の読み込みに失敗した。エラーの詳細は Error ログに記録される。
  "live:failed": [subscriptionId: string];
}

export type InvokeName = keyof typeof invokes;
export type InvokeArgs<K extends InvokeName> = Static<(typeof invokes)[K]["args"]>;
type InvokeResult<K extends InvokeName> = Static<(typeof invokes)[K]["result"]>;
// 契約に固有エラー (error) を宣言した invoke だけがその型を持つ。宣言が無ければ never。
type InvokeDomainError<K extends InvokeName> = K extends InvokeName
  ? (typeof invokes)[K] extends { error: infer E extends TSchema }
    ? Static<E>
    : never
  : never;
// renderer が invoke() で受け取る返事。常に 1 段の Result に揃える。
export type InvokeResponse<K extends InvokeName> = Result<
  InvokeResult<K>,
  InvokeDomainError<K> | UnexpectedError
>;
export type SendName = keyof typeof sends;
export type SendArgs<K extends SendName> = Static<(typeof sends)[K]["args"]>;
type IpcName = InvokeName | SendName;
// invoke か send 1 つを処理する関数の形。誰から届いたかは受け取らない。
// 固有エラーの宣言が無い invoke は素の値を返し、宣言がある invoke だけ Result を返す。
export type IpcHandler<K extends IpcName> = K extends InvokeName
  ? [InvokeDomainError<K>] extends [never]
    ? (...args: InvokeArgs<K>) => InvokeResult<K> | Promise<InvokeResult<K>>
    : (
        ...args: InvokeArgs<K>
      ) =>
        | Result<InvokeResult<K>, InvokeDomainError<K>>
        | Promise<Result<InvokeResult<K>, InvokeDomainError<K>>>
  : K extends SendName
    ? (...args: SendArgs<K>) => void
    : never;
export type EventName = keyof Events;
export type ChannelName = keyof typeof channels;
export type ChannelParams<K extends ChannelName> = Static<(typeof channels)[K]["params"]>;
export type ChannelValue<K extends ChannelName> = Static<(typeof channels)[K]["value"]>;
// 契約にあるすべての invoke と send に、処理を 1 つずつ割り当てる表。組み立て役が、漏れを
// 型の検査で見つけるのに使う。
export type IpcHandlers = { [K in IpcName]: IpcHandler<K> };
// channel ごとの、購読の引数と値の型。
export type ChannelTypes = {
  [K in ChannelName]: { params: ChannelParams<K>; value: ChannelValue<K> };
};
// preload が renderer に出す橋。IPC 名ごとの関数は持たない。
export interface YuruBridge {
  invoke<K extends InvokeName>(name: K, ...args: InvokeArgs<K>): Promise<InvokeResponse<K>>;
  send<K extends SendName>(name: K, ...args: SendArgs<K>): void;
  on<K extends EventName>(name: K, listener: (...args: Events[K]) => void): () => void;
}
