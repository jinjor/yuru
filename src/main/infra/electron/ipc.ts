import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import type { TSchema } from "typebox";
import { Compile } from "typebox/compile";
import type { Result, UnexpectedError } from "../../../shared/result.js";
import { createInvalidArgumentsError } from "../arguments.js";

interface IpcContract {
  invoke: Readonly<Record<string, { args: TSchema; error?: TSchema }>>;
  send: Readonly<Record<string, { args: TSchema }>>;
}

type Handler = (...args: never[]) => unknown;

type AcceptsSender = (name: string, event: IpcMainEvent | IpcMainInvokeEvent) => boolean;

type RecordError = (error: unknown) => { message: string; detail?: string };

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
        throw createInvalidArgumentsError(name, validator, args);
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
        throw createInvalidArgumentsError(name, validator, args);
      }
      handler(...args);
    } catch (error) {
      recordError(error);
    }
  });
}
