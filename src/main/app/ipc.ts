import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { Compile } from "typebox/compile";
import {
  invokeArgs,
  sendArgs,
  type EventName,
  type Events,
  type InvokeName,
  type IpcHandler,
  type IpcName,
  type SendName,
} from "../../shared/ipc.js";
import { toAppError, type Errors } from "../features/errors/index.js";
import { invalidArguments } from "./arguments.js";

// 契約にあるすべての invoke と send に、処理を 1 つずつ割り当てる表。漏れは型の検査で見つかる。
// 処理は引数だけを受け取り、誰から届いたかは登録する側が確かめる。
export type IpcHandlers = {
  [K in IpcName]: IpcHandler<K>;
};

// acceptsSender が認めた送り元からの invoke と send だけを処理する。invoke か send かは契約で
// 決まる。invoke の処理は失敗を Result で返すが、想定外の例外が投げられた場合も error center に
// 記録してから投げ直し、エラーログで気づけるようにする。send は返事をしないので、引数の誤りも
// 例外も記録だけする。認めない送り元からの send は捨てる。
export function registerIpcHandlers(
  handlers: IpcHandlers,
  acceptsSender: (name: IpcName, event: IpcMainEvent | IpcMainInvokeEvent) => boolean,
  errors: Errors,
): void {
  for (const name of Object.keys(invokeArgs) as InvokeName[]) {
    const handler = handlers[name] as (...args: unknown[]) => unknown;
    const validator = Compile(invokeArgs[name]);
    ipcMain.handle(name, async (event, ...args) => {
      if (!acceptsSender(name, event)) {
        throw new Error(`${name} is not accepted from this sender.`);
      }
      try {
        if (!validator.Check(args)) {
          throw invalidArguments(name, validator, args);
        }
        return await handler(...args);
      } catch (error) {
        errors.recordAppError(toAppError(error));
        throw error;
      }
    });
  }
  for (const name of Object.keys(sendArgs) as SendName[]) {
    const handler = handlers[name] as (...args: unknown[]) => void;
    const validator = Compile(sendArgs[name]);
    ipcMain.on(name, (event, ...args) => {
      if (!acceptsSender(name, event)) {
        return;
      }
      try {
        if (!validator.Check(args)) {
          throw invalidArguments(name, validator, args);
        }
        handler(...args);
      } catch (error) {
        errors.recordAppError(toAppError(error));
      }
    });
  }
}

export function sendEvent<K extends EventName>(
  webContents: WebContents,
  name: K,
  ...args: Events[K]
): void {
  webContents.send(name, ...args);
}
