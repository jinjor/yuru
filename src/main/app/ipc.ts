import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { Compile } from "typebox/compile";
import {
  invokeArgs,
  sendArgs,
  type InvokeHandler,
  type InvokeName,
  type EventName,
  type Events,
  type SendArgs,
  type SendName,
} from "../../shared/ipc.js";
import { toAppError, type Errors } from "../features/errors/index.js";
import { invalidArguments } from "./arguments.js";

// 契約にあるすべての invoke に、処理を 1 つずつ割り当てる表。漏れは型の検査で見つかる。
// 処理は引数だけを受け取り、誰から届いたかは登録する側が確かめる。
type InvokeHandlers = {
  [K in InvokeName]: InvokeHandler<K>;
};

type SendHandlers = {
  [K in SendName]: (event: IpcMainEvent, ...args: SendArgs<K>) => void;
};

// acceptsSender が認めた送り元（renderer のメインフレーム）からの invoke だけを処理する。
// 処理は失敗を Result で返すが、想定外の例外が投げられた場合も error center に記録してから
// 投げ直し、エラーログで気づけるようにする。
export function registerInvokeHandlers(
  handlers: InvokeHandlers,
  acceptsSender: (event: IpcMainInvokeEvent) => boolean,
  errors: Errors,
): void {
  for (const name of Object.keys(handlers) as InvokeName[]) {
    const handler = handlers[name] as (...args: unknown[]) => unknown;
    const validator = Compile(invokeArgs[name]);
    ipcMain.handle(name, async (event, ...args) => {
      if (!acceptsSender(event)) {
        throw new Error(`${name} is only accepted from the main frame.`);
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
}

export function registerSendHandlers(handlers: SendHandlers, errors: Errors): void {
  for (const name of Object.keys(handlers) as SendName[]) {
    const handler = handlers[name] as (event: IpcMainEvent, ...args: unknown[]) => void;
    const validator = Compile(sendArgs[name]);
    ipcMain.on(name, (event, ...args) => {
      if (!validator.Check(args)) {
        errors.recordAppError(toAppError(invalidArguments(name, validator, args)));
        return;
      }
      handler(event, ...args);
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
