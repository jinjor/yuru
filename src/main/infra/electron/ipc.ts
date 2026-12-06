import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import type { TSchema } from "typebox";
import { Compile } from "typebox/compile";
import { invalidArguments } from "../arguments.js";

// IPC の契約。channel の名前ごとの引数のスキーマを、invoke (返事をする) と send (返事をしない)
// に分けて持つ。
interface IpcContract {
  invoke: Readonly<Record<string, { args: TSchema }>>;
  send: Readonly<Record<string, { args: TSchema }>>;
}

// channel 1 つの処理。引数は契約のスキーマで確かめてから渡すので、ここでは形を問わない。
type Handler = (...args: never[]) => unknown;

type AcceptsSender = (name: string, event: IpcMainEvent | IpcMainInvokeEvent) => boolean;

// 渡された処理を、それぞれ契約の invoke か send として登録する。どんな channel があるかは
// 知らず、作る側から契約と処理を受け取る。処理は引数だけを受け取り、acceptsSender が認めた
// 送り元からだけ呼ぶ。契約にない名前の処理は、組み立ての誤りなので投げる。
export function registerIpcHandlers(
  contract: IpcContract,
  handlers: Readonly<Record<string, Handler | undefined>>,
  acceptsSender: AcceptsSender,
  recordError: (error: unknown) => void,
): void {
  for (const [name, handler] of Object.entries(handlers)) {
    if (!handler) {
      continue;
    }
    const call = handler as (...args: unknown[]) => unknown;
    const invokeSchema = contract.invoke[name]?.args;
    const sendSchema = contract.send[name]?.args;
    if (invokeSchema) {
      registerInvoke(name, invokeSchema, call, acceptsSender, recordError);
    } else if (sendSchema) {
      registerSend(name, sendSchema, call, acceptsSender, recordError);
    } else {
      throw new Error(`${name} is not in the IPC contract.`);
    }
  }
}

// invoke の処理は失敗を Result で返すが、想定外の例外が投げられた場合も記録してから投げ直し、
// エラーログで気づけるようにする。
function registerInvoke(
  name: string,
  schema: TSchema,
  handler: (...args: unknown[]) => unknown,
  acceptsSender: AcceptsSender,
  recordError: (error: unknown) => void,
): void {
  const validator = Compile(schema);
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
      recordError(error);
      throw error;
    }
  });
}

// send は返事をしないので、引数の誤りも例外も記録だけする。認めない送り元からの send は捨てる。
function registerSend(
  name: string,
  schema: TSchema,
  handler: (...args: unknown[]) => unknown,
  acceptsSender: AcceptsSender,
  recordError: (error: unknown) => void,
): void {
  const validator = Compile(schema);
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
      recordError(error);
    }
  });
}
