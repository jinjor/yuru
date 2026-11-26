import { Compile, type Validator } from "typebox/compile";
import {
  topicParams,
  type InvokeHandler,
  type TopicName,
  type TopicParams,
  type TopicValue,
} from "../../shared/ipc.js";
import { toAppError, type Errors } from "../features/errors/index.js";
import { invalidArguments } from "./arguments.js";

// 決まった間隔での読み直し。画面が見えている間だけ読み直し、whileFocused ならフォーカスも
// ある間だけにする。enabled が false を返す params は、購読を始めたときだけ読む。
interface TopicPolling<K extends TopicName> {
  intervalMs: number;
  whileFocused?: boolean;
  enabled?: (...params: TopicParams<K>) => boolean;
}

// topic ごとの値の出どころ。load で今の値を読む。値が変わりうるときは、情報源が
// invalidate を呼ぶか、poll の間隔ごとに読み直す。attach は、その params を誰かが購読して
// いる間だけ要る準備 (ファイルの監視など) をし、変わったら invalidate を呼ぶ。返す関数は、
// 購読する人がいなくなったときに呼ぶ。
interface TopicSource<K extends TopicName> {
  load(...params: TopicParams<K>): TopicValue<K> | Promise<TopicValue<K>>;
  poll?: TopicPolling<K>;
  attach?(params: TopicParams<K>, invalidate: () => void): () => void;
  // 変わったと知らされて読み直したときの失敗を、Errors にエラーではなく警告として入れる。
  warnOnChangeFailure?: boolean;
}

type TopicSources = { [K in TopicName]: TopicSource<K> };

// ウィンドウの状態。focused はウィンドウがフォーカスを持つかで、main が知っている。visible は
// 画面が見えているかで、renderer しか知らない (macOS では、ほかのウィンドウに覆われたときも
// 見えていない)。
interface WindowState {
  focused: boolean;
  visible: boolean;
}

// 同じ topic・params の購読をまとめたもの。読み直しは 1 回で、全員に送る。
interface Channel {
  key: string;
  topic: TopicName;
  params: unknown[];
  // 購読の ID と、それぞれに最後に送った値。同じ値は送り直さない。
  subscribers: Map<string, string | undefined>;
  // 最後に始めた読み直しの番号。追い越された古い読み直しの結果は送らない。
  loadSequence: number;
  latestLoad: Promise<void> | null;
  // 決まった間隔で読み直すときの間隔。
  intervalMs: number | null;
  // 次の読み直しの予約。間隔ごとの読み直しをしている間は null。
  timer: ReturnType<typeof setTimeout> | null;
  detach: (() => void) | null;
}

// renderer の購読を受け、値が変わったときだけ送る。何をいつ取り直すかは、ここと TopicSources
// だけが決める。
export class Live {
  private readonly sources: TopicSources;
  private readonly send: (subscriptionId: string, value: unknown) => void;
  // フォーカスが戻ったときと見え方が変わったときに、次の予約を待たずに読み直すか。
  private readonly refreshOnReturn: boolean;
  private readonly errors: Errors;
  private readonly channels = new Map<string, Channel>();
  private readonly channelBySubscription = new Map<string, Channel>();
  private readonly validators = new Map<TopicName, Validator>();
  private window: WindowState = { focused: true, visible: true };

  constructor(
    sources: TopicSources,
    send: (subscriptionId: string, value: unknown) => void,
    options: { refreshOnReturn: boolean },
    features: { errors: Errors },
  ) {
    this.sources = sources;
    this.send = send;
    this.refreshOnReturn = options.refreshOnReturn;
    this.errors = features.errors;
    for (const topic of Object.keys(topicParams) as TopicName[]) {
      this.validators.set(topic, Compile(topicParams[topic]));
    }
  }

  // 購読を始めると、今の値を読んで送る。
  subscribe(subscriptionId: string, topic: TopicName, params: unknown[]): void {
    const validator = this.validators.get(topic);
    if (!validator?.Check(params)) {
      throw validator
        ? invalidArguments(topic, validator, params)
        : new Error(`Unknown topic ${topic}.`);
    }
    this.unsubscribe(subscriptionId);
    const key = JSON.stringify([topic, params]);
    const existing = this.channels.get(key);
    const channel = existing ?? this.openChannel(key, topic, params);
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
  async invalidate<K extends TopicName>(
    topic: K,
    matches?: (...params: TopicParams<K>) => boolean,
  ): Promise<void> {
    const reloads: Promise<void>[] = [];
    for (const channel of this.channels.values()) {
      if (channel.topic === topic && (!matches || matches(...(channel.params as TopicParams<K>)))) {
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
    for (const channel of this.channels.values()) {
      if (channel.intervalMs === null || !this.shouldPoll(channel)) {
        continue;
      }
      if (channel.timer === null) {
        // 読み直している最中。その結果を待たずに読み直し、次の予約はそのまま任せる。
        void this.reload(channel);
        continue;
      }
      clearTimeout(channel.timer);
      channel.timer = null;
      void this.poll(channel, false);
    }
  }

  private openChannel(key: string, topic: TopicName, params: unknown[]): Channel {
    const source = this.sources[topic] as TopicSource<TopicName>;
    const typedParams = params as TopicParams<TopicName>;
    const polls = source.poll !== undefined && (source.poll.enabled?.(...typedParams) ?? true);
    const channel: Channel = {
      key,
      topic,
      params,
      subscribers: new Map(),
      loadSequence: 0,
      latestLoad: null,
      intervalMs: polls && source.poll ? source.poll.intervalMs : null,
      timer: null,
      detach: null,
    };
    this.channels.set(key, channel);
    channel.detach =
      source.attach?.(typedParams, () => {
        if (this.channels.get(key) === channel) {
          void this.reload(channel, "change");
        }
      }) ?? null;
    return channel;
  }

  private shouldPoll(channel: Channel): boolean {
    const poll = this.sources[channel.topic].poll;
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

  // 読み直して、前に送った値と違う購読にだけ送る。失敗は Errors に入れる。cause は、変わったと
  // 知らされての読み直し ("change") か、それ以外か。
  private reload(channel: Channel, cause: "change" | "read" = "read"): Promise<void> {
    const warns = cause === "change" && this.sources[channel.topic].warnOnChangeFailure;
    const load = this.load(channel).catch((error: unknown) => {
      if (warns) {
        this.errors.recordAppWarning(toAppError(error));
      } else {
        this.errors.recordAppError(toAppError(error));
      }
    });
    channel.latestLoad = load;
    return load;
  }

  private async load(channel: Channel): Promise<void> {
    const source = this.sources[channel.topic] as TopicSource<TopicName>;
    channel.loadSequence += 1;
    const sequence = channel.loadSequence;
    const value = await source.load(...(channel.params as TopicParams<TopicName>));
    // 読んでいる間に購読がなくなったか、後から始めた読み直しがあれば送らない。
    if (this.channels.get(channel.key) !== channel || channel.loadSequence !== sequence) {
      return;
    }
    const serialized = JSON.stringify(value);
    for (const [subscriptionId, lastSent] of channel.subscribers) {
      if (lastSent !== serialized) {
        channel.subscribers.set(subscriptionId, serialized);
        this.send(subscriptionId, value);
      }
    }
  }
}

export function liveHandlers(live: Live): {
  "live:subscribe": InvokeHandler<"live:subscribe">;
  "live:unsubscribe": InvokeHandler<"live:unsubscribe">;
} {
  return {
    "live:subscribe": (subscriptionId, topic, params) =>
      live.subscribe(subscriptionId, topic, params),
    "live:unsubscribe": (subscriptionId) => live.unsubscribe(subscriptionId),
  };
}
