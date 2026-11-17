import type {
  CommandArgs,
  CommandName,
  CommandResult,
  EventName,
  Events,
  MessageName,
  Messages,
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
export function send<K extends MessageName>(name: K, ...args: Messages[K]): void {
  window.yuru.send(name, ...args);
}

// main からの通知を受け取る。返す関数で受け取りをやめる。
export function subscribe<K extends EventName>(
  name: K,
  listener: (...args: Events[K]) => void,
): () => void {
  return window.yuru.on(name, listener);
}

// main が持つ値を購読する。今の値と、以後は変わったときの値が届く。返す関数で購読をやめる。
export function watch<K extends TopicName>(
  topic: K,
  params: TopicParams<K>,
  listener: (value: TopicValue<K>) => void,
): () => void {
  const subscriptionId = crypto.randomUUID();
  const stop = subscribe("live:value", (id, value) => {
    if (id === subscriptionId) {
      listener(value as TopicValue<K>);
    }
  });
  void invoke("live:subscribe", subscriptionId, topic, params);
  return () => {
    stop();
    void invoke("live:unsubscribe", subscriptionId);
  };
}
