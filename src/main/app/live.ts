import type { TopicName, TopicParams, TopicValue } from "../../shared/ipc.js";
import { toAppError } from "../errors/app-error.js";
import { recordAppError } from "../errors/center.js";

// topic ごとの値の出どころ。load で今の値を読む。値が変わりうるときは、情報源が
// invalidate を呼ぶか、intervalMs ごとに読み直す。whileFocused なら、ウィンドウが
// フォーカスされている間だけ読み直す。
export interface TopicSource<K extends TopicName> {
  load(...params: TopicParams<K>): TopicValue<K> | Promise<TopicValue<K>>;
  intervalMs?: number;
  whileFocused?: boolean;
}

export type TopicSources = { [K in TopicName]: TopicSource<K> };

interface Subscription {
  topic: TopicName;
  params: unknown[];
  // 最後に送った値。同じ値は送り直さない。
  lastSent: string | undefined;
  timer: ReturnType<typeof setTimeout> | null;
}

// renderer の購読を受け、値が変わったときだけ送る。何をいつ取り直すかは、ここと TopicSources
// だけが決める。
export class Live {
  private readonly sources: TopicSources;
  private readonly send: (subscriptionId: string, value: unknown) => void;
  private readonly subscriptions = new Map<string, Subscription>();
  private focused = true;

  constructor(sources: TopicSources, send: (subscriptionId: string, value: unknown) => void) {
    this.sources = sources;
    this.send = send;
  }

  subscribe(subscriptionId: string, topic: TopicName, params: unknown[]): void {
    this.unsubscribe(subscriptionId);
    this.subscriptions.set(subscriptionId, { topic, params, lastSent: undefined, timer: null });
    this.refresh(subscriptionId);
    this.schedule(subscriptionId);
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

  // 情報源の値が変わった。その topic の購読を読み直す。
  invalidate(topic: TopicName): void {
    for (const [subscriptionId, subscription] of this.subscriptions) {
      if (subscription.topic === topic) {
        this.refresh(subscriptionId);
      }
    }
  }

  // フォーカスが戻った瞬間は、次の予定を待たずにすぐ読み直す。
  setFocused(focused: boolean): void {
    this.focused = focused;
    if (!focused) {
      return;
    }
    for (const [subscriptionId, subscription] of this.subscriptions) {
      if (this.sources[subscription.topic].whileFocused) {
        this.refresh(subscriptionId);
      }
    }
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
    const value = await source.load(...(subscription.params as TopicParams<TopicName>));
    // 読んでいる間に購読がやめられていたら送らない。
    if (this.subscriptions.get(subscriptionId) !== subscription) {
      return;
    }
    const serialized = JSON.stringify(value);
    if (serialized === subscription.lastSent) {
      return;
    }
    subscription.lastSent = serialized;
    this.send(subscriptionId, value);
  }

  private schedule(subscriptionId: string): void {
    const subscription = this.subscriptions.get(subscriptionId);
    const source = subscription ? this.sources[subscription.topic] : undefined;
    if (!subscription || !source?.intervalMs) {
      return;
    }
    // 前回の読み直しが終わってから次を予約する。読み直しが間隔より長くかかっても重ならない。
    subscription.timer = setTimeout(() => {
      const loaded =
        !source.whileFocused || this.focused ? this.load(subscriptionId) : Promise.resolve();
      void loaded
        .catch((error: unknown) => {
          recordAppError(toAppError(error));
        })
        .then(() => {
          if (this.subscriptions.get(subscriptionId) === subscription) {
            this.schedule(subscriptionId);
          }
        });
    }, source.intervalMs);
  }
}
