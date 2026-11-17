import type {
  CommandArgs,
  CommandName,
  CommandResult,
  EventName,
  Events,
  MessageName,
  Messages,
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
