import type { TSchema } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import { invalidArguments } from "./arguments.js";

// フォーカスや可視状態が戻ったときに即座に読み直すまでの最小間隔。
// 起動直後の focus や visible・focused の連続通知で同じ読み込みが二重に走るのを防ぐ。
const RETURN_REFRESH_MIN_INTERVAL_MS = 1_000;

// 読み込みにかかった時間に応じて次の予約を延ばすときの上限。
// スリープを挟むと経過時間が数時間になりうるため、通常ありうる読み込み時間で頭打ちにする。
const MAX_POLL_BACKOFF_MS = 30_000;

// channel 1 つの、購読の引数と値の型。
interface ChannelType {
  params: unknown[];
  value: unknown;
}

// 決まった間隔での読み直し。画面が見えている間だけ読み直し、whileFocused ならフォーカスも
// ある間だけにする。enabled が false を返す params は、購読を始めたときだけ読む。
interface ChannelPolling<T extends ChannelType> {
  intervalMs: number;
  whileFocused?: boolean;
  enabled?: (...params: T["params"]) => boolean;
}

// channel ごとの値の出どころ。load で今の値を読む。値が変わりうるときは、情報源が
// invalidate を呼ぶか、poll の間隔ごとに読み直す。attach は、その params を誰かが購読して
// いる間だけ要る準備 (ファイルの監視など) をし、変わったら invalidate を呼ぶ。返す関数は、
// 購読する人がいなくなったときに呼ぶ。
export interface ChannelSource<T extends ChannelType> {
  load(...params: T["params"]): T["value"] | Promise<T["value"]>;
  poll?: ChannelPolling<T>;
  attach?(params: T["params"], invalidate: () => void): () => void;
  // 変わったと知らされて読み直したときの失敗を、エラーではなく警告として記録する。
  warnOnChangeFailure?: boolean;
}

// 中では channel を名前の文字列で扱うので、引数と値の型を問わない形で持つ。
type AnyChannelSource = ChannelSource<ChannelType>;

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
type DeliveryMarker = string | typeof FAILED;

// 同じ channel・params の購読をまとめたもの。読み直しは同時に 1 件だけ動かし、全員に送る。
interface Feed {
  key: string;
  channel: string;
  source: AnyChannelSource;
  params: unknown[];
  // 購読の ID と、それぞれに最後に送った値 (JSON) または失敗の印。同じ状態は送り直さない。
  lastMarkerBySubscription: Map<string, DeliveryMarker | undefined>;
  // 最後に全員へ配った結果。すでに動いているフィードへ合流した購読者には再読み込みせずこれを渡す。
  lastDelivery: { marker: DeliveryMarker; update: LiveUpdate } | null;
  // いま走っている読み直しループ。同じフィードでは同時に 1 本だけ動かす。
  activeLoad: Promise<void> | null;
  // 実行中に届いた次の読み直し要求。何度重なっても完了後にまとめて 1 回だけ読む。
  pendingCause: "change" | "read" | null;
  // 最後に読み直しを始めた・終えた時刻。一度も読んでいなければ null。
  lastLoadedAt: number | null;
  // 決まった間隔で読み直すときの間隔。
  intervalMs: number | null;
  // 次の読み直しの予約。間隔ごとの読み直しをしている間は null。
  timer: ReturnType<typeof setTimeout> | null;
  detach: (() => void) | null;
}

// renderer の購読を受け、値が変わったときだけ送る。何をいつ取り直すかは、ここと channel ごとの
// 読み方 (ChannelSource) だけが決める。どんな channel があるかは知らず、作る側から契約 (channel ごとの
// 購読の引数のスキーマ) と読み方を受け取る。
export class Live<T extends Record<string, ChannelType>> {
  private readonly sources: Map<string, AnyChannelSource>;
  private readonly send: (subscriptionId: string, update: LiveUpdate) => void;
  // フォーカスが戻ったときと見え方が変わったときに、次の予約を待たずに読み直すか。
  private readonly refreshOnReturn: boolean;
  private readonly failures: LiveFailures;
  private readonly feeds = new Map<string, Feed>();
  private readonly feedBySubscription = new Map<string, Feed>();
  private readonly validators: Map<string, Validator>;
  private window: WindowState = { focused: true, visible: true };

  constructor(
    contract: { readonly [K in keyof T]: { params: TSchema } },
    sources: { readonly [K in keyof T]: ChannelSource<T[K]> },
    send: (subscriptionId: string, update: LiveUpdate) => void,
    options: { refreshOnReturn: boolean },
    failures: LiveFailures,
  ) {
    this.sources = new Map(Object.entries(sources) as [string, AnyChannelSource][]);
    this.validators = new Map(
      Object.entries(contract).map(([channel, { params }]) => [channel, Compile(params)]),
    );
    this.send = send;
    this.refreshOnReturn = options.refreshOnReturn;
    this.failures = failures;
  }

  // 購読を始めると、今の値を読んで送る。channel と params は renderer から届くので、契約で確かめる。
  subscribe(subscriptionId: string, channel: string, params: unknown[]): void {
    const validator = this.validators.get(channel);
    const source = this.sources.get(channel);
    if (!validator || !source) {
      throw new Error(`Unknown channel ${channel}.`);
    }
    if (!validator.Check(params)) {
      throw invalidArguments(channel, validator, params);
    }
    this.unsubscribe(subscriptionId);
    const key = JSON.stringify([channel, params]);
    const existing = this.feeds.get(key);
    const feed = existing ?? this.openFeed(key, channel, source, params);
    feed.lastMarkerBySubscription.set(subscriptionId, undefined);
    this.feedBySubscription.set(subscriptionId, feed);
    if (!existing && feed.intervalMs !== null) {
      void this.poll(feed, true);
      return;
    }
    if (existing) {
      if (feed.lastDelivery && feed.lastDelivery.marker !== FAILED) {
        feed.lastMarkerBySubscription.set(subscriptionId, feed.lastDelivery.marker);
        this.send(subscriptionId, feed.lastDelivery.update);
        return;
      }
      if (feed.activeLoad) {
        return;
      }
    }
    void this.reload(feed);
  }

  unsubscribe(subscriptionId: string): void {
    const feed = this.feedBySubscription.get(subscriptionId);
    if (!feed) {
      return;
    }
    this.feedBySubscription.delete(subscriptionId);
    feed.lastMarkerBySubscription.delete(subscriptionId);
    if (feed.lastMarkerBySubscription.size > 0) {
      return;
    }
    this.feeds.delete(feed.key);
    if (feed.timer) {
      clearTimeout(feed.timer);
    }
    feed.detach?.();
  }

  // 画面を読み込み直したときなど、購読していた側がいなくなった。
  unsubscribeAll(): void {
    for (const subscriptionId of Array.from(this.feedBySubscription.keys())) {
      this.unsubscribe(subscriptionId);
    }
  }

  // 情報源の値が変わった。その channel の購読を読み直す。matches を渡すと、params が当てはまる
  // 購読だけを読み直す。読み直した値を送り終えてから解決する。renderer の操作は、これを
  // 待ってから返事をする。値と返事は同じ通り道を順に流れるので、返事を受けた renderer の
  // 手元には、もう操作の結果を反映した値が届いている。
  async invalidate<K extends keyof T & string>(
    channel: K,
    matches?: (...params: T[K]["params"]) => boolean,
  ): Promise<void> {
    const reloads: Promise<void>[] = [];
    for (const feed of this.feeds.values()) {
      if (feed.channel === channel && (!matches || matches(...(feed.params as T[K]["params"])))) {
        reloads.push(this.reload(feed, "change"));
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
    for (const feed of this.feeds.values()) {
      if (feed.intervalMs === null || !this.shouldPoll(feed)) {
        continue;
      }
      if (feed.timer === null) {
        continue;
      }
      if (feed.lastLoadedAt !== null && now - feed.lastLoadedAt < RETURN_REFRESH_MIN_INTERVAL_MS) {
        continue;
      }
      clearTimeout(feed.timer);
      feed.timer = null;
      void this.poll(feed, false);
    }
  }

  private openFeed(
    key: string,
    channel: string,
    source: AnyChannelSource,
    params: unknown[],
  ): Feed {
    const polls = source.poll !== undefined && (source.poll.enabled?.(...params) ?? true);
    const feed: Feed = {
      key,
      channel,
      source,
      params,
      lastMarkerBySubscription: new Map(),
      lastDelivery: null,
      activeLoad: null,
      pendingCause: null,
      lastLoadedAt: null,
      intervalMs: polls && source.poll ? source.poll.intervalMs : null,
      timer: null,
      detach: null,
    };
    this.feeds.set(key, feed);
    try {
      feed.detach =
        source.attach?.(params, () => {
          if (this.feeds.get(key) === feed) {
            void this.reload(feed, "change");
          }
        }) ?? null;
    } catch (error) {
      // attach の失敗で購読者 0 人の壊れたフィードを残すと、再購読時に attach が走らない。
      this.feeds.delete(key);
      throw error;
    }
    return feed;
  }

  private shouldPoll(feed: Feed): boolean {
    const poll = feed.source.poll;
    return this.window.visible && (!poll?.whileFocused || this.window.focused);
  }

  // 最初の 1 回は必ず読み、以降は shouldPoll のときだけ読む。次の予約までは、間隔と今回
  // かかった時間 (上限あり) の長い方だけ待つ。読み直しが重いときも、それだけで手一杯にならない。
  private async poll(feed: Feed, first: boolean): Promise<void> {
    const startedAt = Date.now();
    if (first || this.shouldPoll(feed)) {
      await this.reload(feed);
    }
    if (this.feeds.get(feed.key) !== feed || feed.intervalMs === null) {
      return;
    }
    const backoffMs = Math.min(Date.now() - startedAt, MAX_POLL_BACKOFF_MS);
    feed.timer = setTimeout(
      () => {
        feed.timer = null;
        void this.poll(feed, false);
      },
      Math.max(feed.intervalMs, backoffMs),
    );
  }

  // 読み直して、前に送った状態と違う購読にだけ送る。失敗は記録し、購読側にも知らせる。
  // 同じフィードで既に読み込み中なら並列に始めず、完了後にもう 1 回だけまとめて読む。
  // 返す Promise は、実行中に重なった後続の読み直しまで終わってから解決する。
  // cause は、変わったと知らされての読み直し ("change") か、それ以外か。
  private reload(feed: Feed, cause: "change" | "read" = "read"): Promise<void> {
    if (feed.activeLoad) {
      // 通常読み込みと変更通知が重なったら、失敗を警告に格下げしない "read" を優先する。
      if (feed.pendingCause !== "read") {
        feed.pendingCause = cause;
      }
      return feed.activeLoad;
    }
    const loop = this.drain(feed, cause);
    feed.activeLoad = loop;
    return loop;
  }

  private async drain(feed: Feed, initialCause: "change" | "read"): Promise<void> {
    let cause: "change" | "read" | null = initialCause;
    try {
      while (cause !== null && this.feeds.get(feed.key) === feed) {
        feed.pendingCause = null;
        await this.loadOnce(feed, cause);
        cause = feed.pendingCause;
      }
    } finally {
      feed.activeLoad = null;
      feed.pendingCause = null;
    }
  }

  private async loadOnce(feed: Feed, cause: "change" | "read"): Promise<void> {
    const warns = cause === "change" && feed.source.warnOnChangeFailure;
    feed.lastLoadedAt = Date.now();
    try {
      const value = await feed.source.load(...feed.params);
      this.deliver(feed, JSON.stringify(value), { kind: "value", value });
    } catch (error: unknown) {
      if (warns) {
        this.failures.recordWarning(error);
      } else {
        this.failures.recordError(error);
      }
      this.deliver(feed, FAILED, { kind: "failed" });
    } finally {
      feed.lastLoadedAt = Date.now();
    }
  }

  // 読んでいる間に購読がなくなっていれば送らない。
  private deliver(feed: Feed, marker: string | typeof FAILED, update: LiveUpdate): void {
    if (this.feeds.get(feed.key) !== feed) {
      return;
    }
    feed.lastDelivery = { marker, update };
    for (const [subscriptionId, lastSent] of feed.lastMarkerBySubscription) {
      if (lastSent !== marker) {
        feed.lastMarkerBySubscription.set(subscriptionId, marker);
        this.send(subscriptionId, update);
      }
    }
  }
}
