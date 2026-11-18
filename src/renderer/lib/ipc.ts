import type {
  CommandArgs,
  CommandName,
  CommandResult,
  EventName,
  Events,
  MessageArgs,
  MessageName,
  TopicName,
  TopicParams,
  TopicValue,
} from "../../shared/ipc";

// preload が出す橋に触れるのは、このモジュールだけ。

// main に要求し、返事を待つ。
export function invoke<K extends CommandName>(
  name: K,
  ...args: CommandArgs<K>
): Promise<CommandResult<K>> {
  return window.yuru.invoke(name, ...args);
}

// main に通知する。返事は待たない。
export function send<K extends MessageName>(name: K, ...args: MessageArgs<K>): void {
  window.yuru.send(name, ...args);
}

// main からの通知を受け取る。返す関数で受け取りをやめる。
export function subscribe<K extends EventName>(
  name: K,
  listener: (...args: Events[K]) => void,
): () => void {
  return window.yuru.on(name, listener);
}

// main が持つ値を購読する。今の値と、以後は変わったときの値が届く。
export interface LiveWatch {
  // 購読をやめる。
  stop(): void;
  // 今すぐ読み直させる。読み直した値が届いてから解決する。
  refresh(): Promise<void>;
}

export function watch<K extends TopicName>(
  topic: K,
  params: TopicParams<K>,
  listener: (value: TopicValue<K>) => void,
): LiveWatch {
  reportWindowState();
  const subscriptionId = crypto.randomUUID();
  const stop = subscribe("live:value", (id, value) => {
    if (id === subscriptionId) {
      listener(value as TopicValue<K>);
    }
  });
  void invoke("live:subscribe", subscriptionId, topic, params);
  return {
    stop: () => {
      stop();
      void invoke("live:unsubscribe", subscriptionId);
    },
    refresh: () => invoke("live:refresh", subscriptionId),
  };
}

// main の読み直しは、画面が見えているか・フォーカスがあるかで止まり、戻ったときにすぐ走る。
// その判断に使う画面の状態を main に知らせる。最初の購読のときに始める。
let isReportingWindowState = false;
function reportWindowState(): void {
  if (isReportingWindowState) {
    return;
  }
  isReportingWindowState = true;
  const report = (returned: boolean): void => {
    // iframe にフォーカスが移ったときも document はフォーカスを持ったまま。移り終わってから読む。
    setTimeout(() => {
      send(
        "live:windowState",
        document.hasFocus(),
        document.visibilityState === "visible",
        returned,
      );
    }, 0);
  };
  window.addEventListener("focus", () => report(true));
  window.addEventListener("blur", () => report(false));
  document.addEventListener("visibilitychange", () => report(true));
  report(false);
}
