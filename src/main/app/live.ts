import type { TopicName, TopicParams, TopicValue } from "../../shared/ipc.js";
import { toAppError } from "../errors/app-error.js";
import { recordAppError } from "../errors/center.js";

// 決まった間隔での読み直し。画面が見えている間だけ読み直し、whileFocused ならフォーカスも
// ある間だけにする。enabled が false を返す購読は、最初の 1 回だけ読む。
export interface TopicPolling<K extends TopicName> {
  intervalMs: number;
  whileFocused?: boolean;
  enabled?: (...params: TopicParams<K>) => boolean;
}

// topic ごとの値の出どころ。load で今の値を読む。値が変わりうるときは、情報源が
// invalidate を呼ぶか、poll の間隔ごとに読み直す。
export interface TopicSource<K extends TopicName> {
  load(...params: TopicParams<K>): TopicValue<K> | Promise<TopicValue<K>>;
  poll?: TopicPolling<K>;
}

export type TopicSources = { [K in TopicName]: TopicSource<K> };

// renderer の画面の状態。focused は document がフォーカスを持つか（iframe の中を含む）。
export interface WindowState {
  focused: boolean;
  visible: boolean;
}

interface Subscription {
  topic: TopicName;
  params: unknown[];
  // 最後に送った値。同じ値は送り直さない。
  lastSent: string | undefined;
  // 最後に始めた読み直しの番号。追い越された古い読み直しの結果は送らない。
  loadSequence: number;
  // 決まった間隔で読み直すときの間隔。
  intervalMs: number | null;
  // 次の読み直しの予約。間隔ごとの読み直しをしている間は null。
  timer: ReturnType<typeof setTimeout> | null;
}

// renderer の購読を受け、値が変わったときだけ送る。何をいつ取り直すかは、ここと TopicSources
// だけが決める。
export class Live {
  private readonly sources: TopicSources;
  private readonly send: (subscriptionId: string, value: unknown) => void;
  // フォーカスが戻ったときと見え方が変わったときに、次の予約を待たずに読み直すか。
  private readonly refreshOnReturn: boolean;
  private readonly subscriptions = new Map<string, Subscription>();
  private window: WindowState = { focused: true, visible: true };

  constructor(
    sources: TopicSources,
    send: (subscriptionId: string, value: unknown) => void,
    options: { refreshOnReturn: boolean },
  ) {
    this.sources = sources;
    this.send = send;
    this.refreshOnReturn = options.refreshOnReturn;
  }

  subscribe(subscriptionId: string, topic: TopicName, params: unknown[]): void {
    this.unsubscribe(subscriptionId);
    const poll = this.sources[topic].poll as TopicPolling<TopicName> | undefined;
    const polls =
      poll !== undefined && (poll.enabled?.(...(params as TopicParams<TopicName>)) ?? true);
    const subscription: Subscription = {
      topic,
      params,
      lastSent: undefined,
      loadSequence: 0,
      intervalMs: polls ? poll.intervalMs : null,
      timer: null,
    };
    this.subscriptions.set(subscriptionId, subscription);
    if (subscription.intervalMs === null) {
      this.refresh(subscriptionId);
      return;
    }
    void this.poll(subscriptionId, subscription, true);
  }

  unsubscribe(subscriptionId: string): void {
    const subscription = this.subscriptions.get(subscriptionId);
    if (subscription?.timer) {
      clearTimeout(subscription.timer);
    }
    this.subscriptions.delete(subscriptionId);
  }

  // 画面を読み込み直したときなど、購読していた側がいなくなった。
  unsubscribeAll(): void {
    for (const subscriptionId of this.subscriptions.keys()) {
      this.unsubscribe(subscriptionId);
    }
  }

  // 情報源の値が変わった。その topic の購読を読み直す。matches を渡すと、params が当てはまる
  // 購読だけを読み直す。
  invalidate<K extends TopicName>(
    topic: K,
    matches?: (...params: TopicParams<K>) => boolean,
  ): void {
    for (const [subscriptionId, subscription] of this.subscriptions) {
      if (
        subscription.topic === topic &&
        (!matches || matches(...(subscription.params as TopicParams<K>)))
      ) {
        this.refresh(subscriptionId);
      }
    }
  }

  // 画面の状態が変わった。returned は、フォーカスが戻ったか見え方が変わったという知らせ。
  // refreshOnReturn なら、そのとき読み直せる購読を次の予約を待たずに読み直す。
  updateWindow(state: Partial<WindowState>, returned: boolean): void {
    this.window = { ...this.window, ...state };
    if (!returned || !this.refreshOnReturn) {
      return;
    }
    for (const [subscriptionId, subscription] of this.subscriptions) {
      if (subscription.intervalMs === null || !this.shouldPoll(subscription)) {
        continue;
      }
      if (subscription.timer === null) {
        // 読み直している最中。その結果を待たずに読み直し、次の予約はそのまま任せる。
        this.refresh(subscriptionId);
        continue;
      }
      clearTimeout(subscription.timer);
      subscription.timer = null;
      void this.poll(subscriptionId, subscription, false);
    }
  }

  private shouldPoll(subscription: Subscription): boolean {
    const poll = this.sources[subscription.topic].poll;
    return this.window.visible && (!poll?.whileFocused || this.window.focused);
  }

  // 最初の 1 回は必ず読み、以降は shouldPoll のときだけ読む。次の予約までは、間隔と今回
  // かかった時間の長い方だけ待つ。読み直しが重いときも、それだけで手一杯にならない。
  private async poll(
    subscriptionId: string,
    subscription: Subscription,
    first: boolean,
  ): Promise<void> {
    const startedAt = Date.now();
    if (first || this.shouldPoll(subscription)) {
      await this.load(subscriptionId).catch((error: unknown) => {
        recordAppError(toAppError(error));
      });
    }
    if (
      this.subscriptions.get(subscriptionId) !== subscription ||
      subscription.intervalMs === null
    ) {
      return;
    }
    subscription.timer = setTimeout(
      () => {
        subscription.timer = null;
        void this.poll(subscriptionId, subscription, false);
      },
      Math.max(subscription.intervalMs, Date.now() - startedAt),
    );
  }

  private refresh(subscriptionId: string): void {
    void this.load(subscriptionId).catch((error: unknown) => {
      recordAppError(toAppError(error));
    });
  }

  private async load(subscriptionId: string): Promise<void> {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) {
      return;
    }
    const source = this.sources[subscription.topic] as TopicSource<TopicName>;
    subscription.loadSequence += 1;
    const sequence = subscription.loadSequence;
    const value = await source.load(...(subscription.params as TopicParams<TopicName>));
    // 読んでいる間に購読がやめられたか、後から始めた読み直しがあれば送らない。
    if (
      this.subscriptions.get(subscriptionId) !== subscription ||
      subscription.loadSequence !== sequence
    ) {
      return;
    }
    const serialized = JSON.stringify(value);
    if (serialized === subscription.lastSent) {
      return;
    }
    subscription.lastSent = serialized;
    this.send(subscriptionId, value);
  }
}
