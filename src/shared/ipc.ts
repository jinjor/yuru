import Type, { type Static, type TSchema } from "typebox";
import type { Result, UnexpectedError } from "./result.js";
import { agentsContract } from "./agents.js";
import { bookmarksContract } from "./bookmarks.js";
import { changesContract } from "./changes.js";
import { codeNavigationContract } from "./code-navigation.js";
import { codeSearchContract } from "./code-search.js";
import { filesystemContract } from "./filesystem.js";
import { errorsContract } from "./errors.js";
import { externalUrlContract } from "./external-url.js";
import { layoutContract } from "./layout.js";
import { mobileTerminalsContract } from "./mobile-terminals.js";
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

const SubscriptionId = Type.String();
const Channel = Type.String();
const Visible = Type.Boolean();

export const invokes = {
  ...agentsContract.invokes,
  ...bookmarksContract.invokes,
  ...codeNavigationContract.invokes,
  ...codeSearchContract.invokes,
  ...filesystemContract.invokes,
  ...errorsContract.invokes,
  ...externalUrlContract.invokes,
  ...layoutContract.invokes,
  ...mobileTerminalsContract.invokes,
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
  "live:subscribe": {
    args: Type.Tuple([SubscriptionId, Channel, Type.Array(Type.Unknown())]),
    result: Type.Unsafe<void>({}),
  },
  "live:unsubscribe": {
    args: Type.Tuple([SubscriptionId]),
    result: Type.Unsafe<void>({}),
  },
} satisfies Record<string, { args: TSchema; result: TSchema; error?: TSchema }>;

export const sends = {
  ...errorsContract.sends,
  ...previewContract.sends,
  ...terminalRuntimesContract.sends,
  "window:reportVisibility": {
    args: Type.Tuple([Visible]),
  },
} satisfies Record<string, { args: TSchema }>;

export const channels = {
  ...bookmarksContract.channels,
  ...changesContract.channels,
  ...filesystemContract.channels,
  ...errorsContract.channels,
  ...layoutContract.channels,
  ...mobileTerminalsContract.channels,
  ...previewContract.channels,
  ...rateLimitContract.channels,
  ...reviewContract.channels,
  ...sessionsContract.channels,
  ...planUsageContract.channels,
  ...topicsContract.channels,
  ...worktreesContract.channels,
  ...yuruUpdateContract.channels,
} satisfies Record<string, { params: TSchema; value: TSchema }>;

export interface Events extends TerminalRuntimesEvents {
  "live:value": [subscriptionId: string, value: unknown];
  "live:failed": [subscriptionId: string];
}

export type InvokeName = keyof typeof invokes;
export type InvokeArgs<K extends InvokeName> = Static<(typeof invokes)[K]["args"]>;
type InvokeResult<K extends InvokeName> = Static<(typeof invokes)[K]["result"]>;
type InvokeDomainError<K extends InvokeName> = K extends InvokeName
  ? (typeof invokes)[K] extends { error: infer E extends TSchema }
    ? Static<E>
    : never
  : never;
export type InvokeResponse<K extends InvokeName> = Result<
  InvokeResult<K>,
  InvokeDomainError<K> | UnexpectedError
>;
export type SendName = keyof typeof sends;
export type SendArgs<K extends SendName> = Static<(typeof sends)[K]["args"]>;
type IpcName = InvokeName | SendName;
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
export type IpcHandlers = { [K in IpcName]: IpcHandler<K> };
export type ChannelTypes = {
  [K in ChannelName]: { params: ChannelParams<K>; value: ChannelValue<K> };
};
export interface YuruBridge {
  invoke<K extends InvokeName>(name: K, ...args: InvokeArgs<K>): Promise<InvokeResponse<K>>;
  send<K extends SendName>(name: K, ...args: SendArgs<K>): void;
  on<K extends EventName>(name: K, listener: (...args: Events[K]) => void): () => void;
}
