import type {
  InvokeArgs,
  InvokeName,
  InvokeResponse,
  EventName,
  Events,
  SendArgs,
  SendName,
  ChannelName,
  ChannelParams,
  ChannelValue,
} from "../../shared/ipc";

// preload が出す橋に触れるのは、このモジュールだけ。

// main に要求し、返事を待つ。
export function invoke<K extends InvokeName>(
  name: K,
  ...args: InvokeArgs<K>
): Promise<InvokeResponse<K>> {
  return window.yuru.invoke(name, ...args);
}

// main に通知する。返事は待たない。
export function send<K extends SendName>(name: K, ...args: SendArgs<K>): void {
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
// renderer の操作 (invoke) の返事が届いた時点で、その操作の結果を反映した値はもう届いている。
interface LiveWatch {
  // 購読をやめる。
  stop(): void;
}

type LiveWatchEvent<K extends ChannelName> =
  | { kind: "value"; value: ChannelValue<K> }
  | { kind: "failed" };

export function watch<K extends ChannelName>(
  channel: K,
  params: ChannelParams<K>,
  listener: (event: LiveWatchEvent<K>) => void,
): LiveWatch {
  reportVisibility();
  const subscriptionId = crypto.randomUUID();
  let stopped = false;
  const stopValue = subscribe("live:value", (id, value) => {
    if (id === subscriptionId) {
      listener({ kind: "value", value: value as ChannelValue<K> });
    }
  });
  const stopFailed = subscribe("live:failed", (id) => {
    if (id === subscriptionId) {
      listener({ kind: "failed" });
    }
  });
  void invoke("live:subscribe", subscriptionId, channel, params).then(
    (result) => {
      if (!stopped && !result.ok) {
        listener({ kind: "failed" });
      }
    },
    () => {
      if (!stopped) {
        listener({ kind: "failed" });
      }
    },
  );
  return {
    stop: () => {
      stopped = true;
      stopValue();
      stopFailed();
      void invoke("live:unsubscribe", subscriptionId);
    },
  };
}

// main の読み直しは、画面が見えている間だけ走り、また見えるようになったらすぐ走る。
// 見えているかは renderer にしか分からないので、main に知らせる。最初の購読のときに始める。
let isReportingVisibility = false;
function reportVisibility(): void {
  if (isReportingVisibility) {
    return;
  }
  isReportingVisibility = true;
  const report = (): void => {
    send("window:reportVisibility", document.visibilityState === "visible");
  };
  document.addEventListener("visibilitychange", report);
  report();
}
