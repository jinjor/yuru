import type { TSchema } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import { invalidArguments } from "./arguments.js";

// フォーカスや可視状態が戻ったときに即座に読み直すまでの最小間隔。
// 起動直後の focus や visible・focused の連続通知で同じ読み込みが二重に走るのを防ぐ。
const RETURN_REFRESH_MIN_INTERVAL_MS = 1_000;

// topic 1 つの、購読の引数と値の型。
interface TopicType {
  params: unknown[];
  value: unknown;
}

// 決まった間隔での読み直し。画面が見えている間だけ読み直し、whileFocused ならフォーカスも
// ある間だけにする。enabled が false を返す params は、購読を始めたときだけ読む。
interface TopicPolling<T extends TopicType> {
  intervalMs: number;
  whileFocused?: boolean;
  enabled?: (...params: T["params"]) => boolean;
}

// topic ごとの値の出どころ。load で今の値を読む。値が変わりうるときは、情報源が
// invalidate を呼ぶか、poll の間隔ごとに読み直す。attach は、その params を誰かが購読して
// いる間だけ要る準備 (ファイルの監視など) をし、変わったら invalidate を呼ぶ。返す関数は、
// 購読する人がいなくなったときに呼ぶ。
export interface TopicSource<T extends TopicType> {
  load(...params: T["params"]): T["value"] | Promise<T["value"]>;
  poll?: TopicPolling<T>;
  attach?(params: T["params"], invalidate: () => void): () => void;
  // 変わったと知らされて読み直したときの失敗を、エラーではなく警告として記録する。
  warnOnChangeFailure?: boolean;
}

// 中では topic を名前の文字列で扱うので、引数と値の型を問わない形で持つ。
type AnyTopicSource = TopicSource<TopicType>;

// 読み直しの失敗の記録先。
interface LiveFailures {
  recordError(error: unknown): void;
  recordWarning(error: unknown): void;
}

// ウィンドウの状態。focused はウィンドウがフォーカスを持つかで、main が知っている。visible は
// 画面が見えているかで、renderer しか知らない (macOS では、ほかのウィンドウに覆われたときも
// 見えていない)。
interface WindowState {
  focused: boolean;
  visible: boolean;
}

// 購読している側へ送る出来事。値が届いたか、読み込みに失敗したか。
type LiveUpdate = { kind: "value"; value: unknown } | { kind: "failed" };

// 最後に送った内容が「失敗」であることを表す印。同じ失敗の連続送信を避けつつ、
// 次に前回と同じ値へ回復したときは送り直せるようにする。
const FAILED = Symbol("failed");

// 同じ topic・params の購読をまとめたもの。読み直しは 1 回で、全員に送る。
interface Channel {
  key: string;
  topic: string;
  source: AnyTopicSource;
  params: unknown[];
  // 購読の ID と、それぞれに最後に送った値 (JSON) または失敗の印。同じ状態は送り直さない。
  subscribers: Map<string, string | typeof FAILED | undefined>;
  // 最後に始めた読み直しの番号。追い越された古い読み直しの結果は送らない。
  loadSequence: number;
  latestLoad: Promise<void> | null;
  // 最後に読み直しを始めた・終えた時刻。一度も読んでいなければ null。
  lastLoadedAt: number | null;
  // 決まった間隔で読み直すときの間隔。
  intervalMs: number | null;
  // 次の読み直しの予約。間隔ごとの読み直しをしている間は null。
  timer: ReturnType<typeof setTimeout> | null;
  detach: (() => void) | null;
}

// renderer の購読を受け、値が変わったときだけ送る。何をいつ取り直すかは、ここと topic ごとの
// 読み方 (TopicSource) だけが決める。どんな topic があるかは知らず、作る側から契約 (topic ごとの
// 購読の引数のスキーマ) と読み方を受け取る。
export class Live<T extends Record<string, TopicType>> {
  private readonly sources: Map<string, AnyTopicSource>;
  private readonly send: (subscriptionId: string, update: LiveUpdate) => void;
  // フォーカスが戻ったときと見え方が変わったときに、次の予約を待たずに読み直すか。
  private readonly refreshOnReturn: boolean;
  private readonly failures: LiveFailures;
  private readonly channels = new Map<string, Channel>();
  private readonly channelBySubscription = new Map<string, Channel>();
  private readonly validators: Map<string, Validator>;
  private window: WindowState = { focused: true, visible: true };

  constructor(
    contract: { readonly [K in keyof T]: { params: TSchema } },
    sources: { readonly [K in keyof T]: TopicSource<T[K]> },
    send: (subscriptionId: string, update: LiveUpdate) => void,
    options: { refreshOnReturn: boolean },
    failures: LiveFailures,
  ) {
    this.sources = new Map(Object.entries(sources) as [string, AnyTopicSource][]);
    this.validators = new Map(
      Object.entries(contract).map(([topic, { params }]) => [topic, Compile(params)]),
    );
    this.send = send;
    this.refreshOnReturn = options.refreshOnReturn;
    this.failures = failures;
  }

  // 購読を始めると、今の値を読んで送る。topic と params は renderer から届くので、契約で確かめる。
  subscribe(subscriptionId: string, topic: string, params: unknown[]): void {
    const validator = this.validators.get(topic);
    const source = this.sources.get(topic);
    if (!validator || !source) {
      throw new Error(`Unknown topic ${topic}.`);
    }
    if (!validator.Check(params)) {
      throw invalidArguments(topic, validator, params);
    }
    this.unsubscribe(subscriptionId);
    const key = JSON.stringify([topic, params]);
    const existing = this.channels.get(key);
    const channel = existing ?? this.openChannel(key, topic, source, params);
    channel.subscribers.set(subscriptionId, undefined);
    this.channelBySubscription.set(subscriptionId, channel);
    if (!existing && channel.intervalMs !== null) {
      void this.poll(channel, true);
      return;
    }
    void this.reload(channel);
  }

  unsubscribe(subscriptionId: string): void {
    const channel = this.channelBySubscription.get(subscriptionId);
    if (!channel) {
      return;
    }
    this.channelBySubscription.delete(subscriptionId);
    channel.subscribers.delete(subscriptionId);
    if (channel.subscribers.size > 0) {
      return;
    }
    this.channels.delete(channel.key);
    if (channel.timer) {
      clearTimeout(channel.timer);
    }
    channel.detach?.();
  }

  // 画面を読み込み直したときなど、購読していた側がいなくなった。
  unsubscribeAll(): void {
    for (const subscriptionId of Array.from(this.channelBySubscription.keys())) {
      this.unsubscribe(subscriptionId);
    }
  }

  // 情報源の値が変わった。その topic の購読を読み直す。matches を渡すと、params が当てはまる
  // 購読だけを読み直す。読み直した値を送り終えてから解決する。renderer の操作は、これを
  // 待ってから返事をする。値と返事は同じ通り道を順に流れるので、返事を受けた renderer の
  // 手元には、もう操作の結果を反映した値が届いている。
  async invalidate<K extends keyof T & string>(
    topic: K,
    matches?: (...params: T[K]["params"]) => boolean,
  ): Promise<void> {
    const reloads: Promise<void>[] = [];
    for (const channel of this.channels.values()) {
      if (channel.topic === topic && (!matches || matches(...(channel.params as T[K]["params"])))) {
        reloads.push(this.settle(channel, this.reload(channel, "change")));
      }
    }
    await Promise.all(reloads);
  }

  // ウィンドウの状態が変わった。フォーカスが戻ったか、また見えるようになったとき、
  // refreshOnReturn なら、読み直せる購読を次の予約を待たずに読み直す。
  updateWindow(state: Partial<WindowState>): void {
    const previous = this.window;
    this.window = { ...previous, ...state };
    const returned =
      (!previous.focused && this.window.focused) || (!previous.visible && this.window.visible);
    if (!returned || !this.refreshOnReturn) {
      return;
    }
    const now = Date.now();
    for (const channel of this.channels.values()) {
      if (channel.intervalMs === null || !this.shouldPoll(channel)) {
        continue;
      }
      if (channel.timer === null) {
        continue;
      }
      if (
        channel.lastLoadedAt !== null &&
        now - channel.lastLoadedAt < RETURN_REFRESH_MIN_INTERVAL_MS
      ) {
        continue;
      }
      clearTimeout(channel.timer);
      channel.timer = null;
      void this.poll(channel, false);
    }
  }

  private openChannel(
    key: string,
    topic: string,
    source: AnyTopicSource,
    params: unknown[],
  ): Channel {
    const polls = source.poll !== undefined && (source.poll.enabled?.(...params) ?? true);
    const channel: Channel = {
      key,
      topic,
      source,
      params,
      subscribers: new Map(),
      loadSequence: 0,
      latestLoad: null,
      lastLoadedAt: null,
      intervalMs: polls && source.poll ? source.poll.intervalMs : null,
      timer: null,
      detach: null,
    };
    this.channels.set(key, channel);
    channel.detach =
      source.attach?.(params, () => {
        if (this.channels.get(key) === channel) {
          void this.reload(channel, "change");
        }
      }) ?? null;
    return channel;
  }

  private shouldPoll(channel: Channel): boolean {
    const poll = channel.source.poll;
    return this.window.visible && (!poll?.whileFocused || this.window.focused);
  }

  // 最初の 1 回は必ず読み、以降は shouldPoll のときだけ読む。次の予約までは、間隔と今回
  // かかった時間の長い方だけ待つ。読み直しが重いときも、それだけで手一杯にならない。
  private async poll(channel: Channel, first: boolean): Promise<void> {
    const startedAt = Date.now();
    if (first || this.shouldPoll(channel)) {
      await this.reload(channel);
    }
    if (this.channels.get(channel.key) !== channel || channel.intervalMs === null) {
      return;
    }
    channel.timer = setTimeout(
      () => {
        channel.timer = null;
        void this.poll(channel, false);
      },
      Math.max(channel.intervalMs, Date.now() - startedAt),
    );
  }

  // load の読み直しが終わるまで待つ。待っている間に始まった読み直しがあれば、load の結果は
  // 送られていないので、その結果を待つ。
  private async settle(channel: Channel, load: Promise<void>): Promise<void> {
    let latest = load;
    await latest;
    while (channel.latestLoad && channel.latestLoad !== latest) {
      latest = channel.latestLoad;
      await latest;
    }
  }

  // 読み直して、前に送った状態と違う購読にだけ送る。失敗は記録し、購読側にも知らせる。
  // cause は、変わったと知らされての読み直し ("change") か、それ以外か。
  private reload(channel: Channel, cause: "change" | "read" = "read"): Promise<void> {
    const warns = cause === "change" && channel.source.warnOnChangeFailure;
    channel.lastLoadedAt = Date.now();
    channel.loadSequence += 1;
    const sequence = channel.loadSequence;
    const load = this.load(channel, sequence)
      .catch((error: unknown) => {
        if (warns) {
          this.failures.recordWarning(error);
        } else {
          this.failures.recordError(error);
        }
        this.deliver(channel, sequence, FAILED, { kind: "failed" });
      })
      .finally(() => {
        channel.lastLoadedAt = Date.now();
      });
    channel.latestLoad = load;
    return load;
  }

  private async load(channel: Channel, sequence: number): Promise<void> {
    const value = await channel.source.load(...channel.params);
    this.deliver(channel, sequence, JSON.stringify(value), { kind: "value", value });
  }

  // 読んでいる間に購読がなくなったか、後から始めた読み直しがあれば送らない。
  private deliver(
    channel: Channel,
    sequence: number,
    marker: string | typeof FAILED,
    update: LiveUpdate,
  ): void {
    if (this.channels.get(channel.key) !== channel || channel.loadSequence !== sequence) {
      return;
    }
    for (const [subscriptionId, lastSent] of channel.subscribers) {
      if (lastSent !== marker) {
        channel.subscribers.set(subscriptionId, marker);
        this.send(subscriptionId, update);
      }
    }
  }
}
