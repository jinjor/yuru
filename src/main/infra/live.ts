import type { TSchema } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import { createInvalidArgumentsError } from "./arguments.js";

const RETURN_REFRESH_MIN_INTERVAL_MS = 1_000;

const MAX_POLL_BACKOFF_MS = 30_000;

interface ChannelType {
  params: unknown[];
  value: unknown;
}

interface ChannelPolling<T extends ChannelType> {
  intervalMs: number;
  whileFocused?: boolean;
  isEnabled?: (...params: T["params"]) => boolean;
}

export interface ChannelSource<T extends ChannelType> {
  load(...params: T["params"]): T["value"] | Promise<T["value"]>;
  poll?: ChannelPolling<T>;
  attach?(params: T["params"], invalidate: () => void): () => void;
  warnOnChangeFailure?: boolean;
}

type AnyChannelSource = ChannelSource<ChannelType>;

interface LiveFailures {
  recordError(error: unknown): void;
  recordWarning(error: unknown): void;
}

interface WindowState {
  focused: boolean;
  visible: boolean;
}

type LiveUpdate = { kind: "value"; value: unknown } | { kind: "failed" };

const FAILED = Symbol("failed");
type DeliveryMarker = string | typeof FAILED;

interface Feed {
  key: string;
  channel: string;
  source: AnyChannelSource;
  params: unknown[];
  lastMarkerBySubscription: Map<string, DeliveryMarker | undefined>;
  lastDelivery: { marker: DeliveryMarker; update: LiveUpdate } | null;
  activeLoad: Promise<void> | null;
  pendingCause: "change" | "read" | null;
  lastLoadedAt: number | null;
  intervalMs: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  detach: (() => void) | null;
}

export class Live<T extends Record<string, ChannelType>> {
  private readonly sources: Map<string, AnyChannelSource>;
  private readonly send: (subscriptionId: string, update: LiveUpdate) => void;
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

  subscribe(subscriptionId: string, channel: string, params: unknown[]): void {
    const validator = this.validators.get(channel);
    const source = this.sources.get(channel);
    if (!validator || !source) {
      throw new Error(`Unknown channel ${channel}.`);
    }
    if (!validator.Check(params)) {
      throw createInvalidArgumentsError(channel, validator, params);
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

  unsubscribeAll(): void {
    for (const subscriptionId of Array.from(this.feedBySubscription.keys())) {
      this.unsubscribe(subscriptionId);
    }
  }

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
    const polls = source.poll !== undefined && (source.poll.isEnabled?.(...params) ?? true);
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
      this.feeds.delete(key);
      throw error;
    }
    return feed;
  }

  private shouldPoll(feed: Feed): boolean {
    const poll = feed.source.poll;
    return this.window.visible && (!poll?.whileFocused || this.window.focused);
  }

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

  private reload(feed: Feed, cause: "change" | "read" = "read"): Promise<void> {
    if (feed.activeLoad) {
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
