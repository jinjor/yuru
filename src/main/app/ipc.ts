import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import type {
  CommandHandler,
  CommandName,
  EventName,
  Events,
  MessageName,
  Messages,
} from "../../shared/ipc.js";
import { toAppError } from "../errors/app-error.js";
import { recordAppError } from "../errors/center.js";

// 契約にあるすべての command に、処理を 1 つずつ割り当てる表。漏れは型の検査で見つかる。
// 処理は引数だけを受け取り、誰から届いたかは登録する側が確かめる。
export type CommandHandlers = {
  [K in CommandName]: CommandHandler<K>;
};

export type MessageHandlers = {
  [K in MessageName]: (event: IpcMainEvent, ...args: Messages[K]) => void;
};

// acceptsSender が認めた送り元（renderer のメインフレーム）からの command だけを処理する。
// 処理は失敗を Result で返すが、想定外の例外が投げられた場合も error center に記録してから
// 投げ直し、エラーログで気づけるようにする。
export function registerCommandHandlers(
  handlers: CommandHandlers,
  acceptsSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  for (const name of Object.keys(handlers) as CommandName[]) {
    const handler = handlers[name] as (...args: unknown[]) => unknown;
    ipcMain.handle(name, async (event, ...args) => {
      if (!acceptsSender(event)) {
        throw new Error(`The ${name} command is only accepted from the main frame.`);
      }
      try {
        return await handler(...args);
      } catch (error) {
        recordAppError(toAppError(error));
        throw error;
      }
    });
  }
}

export function registerMessageHandlers(handlers: MessageHandlers): void {
  for (const name of Object.keys(handlers) as MessageName[]) {
    const handler = handlers[name] as (event: IpcMainEvent, ...args: unknown[]) => void;
    ipcMain.on(name, handler);
  }
}

export function sendEvent<K extends EventName>(
  webContents: WebContents,
  name: K,
  ...args: Events[K]
): void {
  webContents.send(name, ...args);
}
