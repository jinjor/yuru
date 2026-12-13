import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import type { TSchema } from "typebox";
import { Compile } from "typebox/compile";
import type { Result, UnexpectedError } from "../../../shared/result.js";
import { invalidArguments } from "../arguments.js";

// IPC の契約。channel の名前ごとの引数のスキーマを、invoke (返事をする) と send (返事をしない)
// に分けて持つ。invoke に error があるときは、処理が固有エラーを Result で返す。
interface IpcContract {
  invoke: Readonly<Record<string, { args: TSchema; error?: TSchema }>>;
  send: Readonly<Record<string, { args: TSchema }>>;
}

// channel 1 つの処理。引数は契約のスキーマで確かめてから渡すので、ここでは形を問わない。
type Handler = (...args: never[]) => unknown;

type AcceptsSender = (name: string, event: IpcMainEvent | IpcMainInvokeEvent) => boolean;

type RecordError = (error: unknown) => { message: string; detail?: string };

// 渡された処理を、それぞれ契約の invoke か send として登録する。どんな channel があるかは
// 知らず、作る側から契約と処理を受け取る。処理は引数だけを受け取り、acceptsSender が認めた
// 送り元からだけ呼ぶ。契約にない名前の処理は、組み立ての誤りなので投げる。
export function registerIpcHandlers(
  contract: IpcContract,
  handlers: Readonly<Record<string, Handler | undefined>>,
  acceptsSender: AcceptsSender,
  recordError: RecordError,
): void {
  for (const [name, handler] of Object.entries(handlers)) {
    if (!handler) {
      continue;
    }
    const call = handler as (...args: unknown[]) => unknown;
    const invokeContract = contract.invoke[name];
    const sendSchema = contract.send[name]?.args;
    if (invokeContract) {
      registerInvoke(
        name,
        invokeContract.args,
        invokeContract.error !== undefined,
        call,
        acceptsSender,
        recordError,
      );
    } else if (sendSchema) {
      registerSend(name, sendSchema, call, acceptsSender, recordError);
    } else {
      throw new Error(`${name} is not in the IPC contract.`);
    }
  }
}

// invoke の返事は常に 1 段の Result に揃える。固有エラーの宣言が無い処理の戻り値は ok で包み、
// 想定外の例外は記録したうえで kind: "unexpected" の失敗として返す。
function registerInvoke(
  name: string,
  schema: TSchema,
  hasDomainError: boolean,
  handler: (...args: unknown[]) => unknown,
  acceptsSender: AcceptsSender,
  recordError: RecordError,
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
      const value = await handler(...args);
      return hasDomainError ? value : ({ ok: true, data: value } satisfies Result<unknown, never>);
    } catch (error) {
      const recorded = recordError(error);
      return {
        ok: false,
        error: {
          kind: "unexpected",
          message: recorded.message,
          detail: recorded.detail,
        },
      } satisfies Result<never, UnexpectedError>;
    }
  });
}

// send は返事をしないので、引数の誤りも例外も記録だけする。認めない送り元からの send は捨てる。
function registerSend(
  name: string,
  schema: TSchema,
  handler: (...args: unknown[]) => unknown,
  acceptsSender: AcceptsSender,
  recordError: RecordError,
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
