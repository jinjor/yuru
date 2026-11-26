import assert from "node:assert/strict";
import { test, vi, type TestContext } from "vitest";
import { registerIpcHandlers, type IpcHandlers } from "../../../src/main/app/ipc.ts";
import { Errors } from "../../../src/main/features/errors/errors.ts";

type Listener = (event: unknown, ...args: unknown[]) => unknown;

const ipcMain = vi.hoisted(() => ({
  handled: new Map<string, Listener>(),
  listened: new Map<string, Listener>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, listener: Listener) => ipcMain.handled.set(name, listener),
    on: (name: string, listener: Listener) => ipcMain.listened.set(name, listener),
  },
}));

const accepted = { accepted: true };
const rejected = { accepted: false };

// 契約のすべての名前に処理が要るので、テストで呼ばない名前には何もしない処理を返す。
function register(t: TestContext, handlers: Partial<IpcHandlers>) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  t.onTestFinished(() => {
    ipcMain.handled.clear();
    ipcMain.listened.clear();
  });
  const errors = new Errors({ noticesChanged: () => {} });
  const table = new Proxy(handlers, {
    get: (target, name: string) => target[name as keyof IpcHandlers] ?? (() => undefined),
  });
  registerIpcHandlers(
    table as IpcHandlers,
    (_name, event) => (event as unknown) === accepted,
    errors,
  );
  return errors;
}

test("send は認めた送り元からだけ、引数だけを渡して処理する", (t) => {
  const calls: unknown[][] = [];
  register(t, { "pty:resize": (...args) => calls.push(args) });
  const listener = ipcMain.listened.get("pty:resize");

  listener?.(accepted, "runtime-1", 80, 24);
  listener?.(rejected, "runtime-1", 100, 30);

  assert.deepEqual(calls, [["runtime-1", 80, 24]]);
});

test("send の引数の誤りと処理の例外は、返事の代わりに記録する", (t) => {
  const errors = register(t, {
    "pty:resize": () => {
      throw new Error("resize failed");
    },
  });
  const listener = ipcMain.listened.get("pty:resize");

  listener?.(accepted, "runtime-1", "80", 24);
  listener?.(accepted, "runtime-1", 80, 24);

  assert.deepEqual(
    errors.listErrorNotices().map((notice) => notice.message),
    ["resize failed", "Invalid arguments for pty:resize: /1 must be number"],
  );
});

test("invoke は認めない送り元からだと処理せずに投げる", async (t) => {
  let cleared = false;
  register(t, {
    "errors:clear": () => {
      cleared = true;
    },
  });
  const listener = ipcMain.handled.get("errors:clear");

  await assert.rejects(async () => listener?.(rejected), /not accepted/);
  await listener?.(accepted);

  assert.equal(cleared, true);
});
