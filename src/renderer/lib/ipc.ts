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

export function invoke<K extends InvokeName>(
  name: K,
  ...args: InvokeArgs<K>
): Promise<InvokeResponse<K>> {
  return window.yuru.invoke(name, ...args);
}

export function send<K extends SendName>(name: K, ...args: SendArgs<K>): void {
  window.yuru.send(name, ...args);
}

export function subscribe<K extends EventName>(
  name: K,
  listener: (...args: Events[K]) => void,
): () => void {
  return window.yuru.on(name, listener);
}

interface LiveWatch {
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
