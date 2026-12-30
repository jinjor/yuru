import assert from "node:assert/strict";
import { test, vi, type TestContext } from "vitest";
import { registerIpcHandlers } from "../../../../src/main/infra/electron/ipc.ts";
import { formatAppError } from "../../../../src/main/services/errors/app-error.ts";
import { Errors } from "../../../../src/main/services/errors/errors.ts";
import { invokes, sends, type IpcHandlers } from "../../../../src/shared/ipc.ts";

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

// テストで使う IPC 名の処理だけを、Yuru の契約で登録する。
function register(t: TestContext, handlers: Partial<IpcHandlers>) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  t.onTestFinished(() => {
    ipcMain.handled.clear();
    ipcMain.listened.clear();
  });
  const errors = new Errors({ onNoticesChanged: () => {} });
  registerIpcHandlers(
    { invoke: invokes, send: sends },
    handlers,
    (_name, event) => (event as unknown) === accepted,
    (error) => errors.recordAppError(formatAppError(error)),
  );
  return errors;
}

test("send は認めた送り元からだけ、引数だけを渡して処理する", (t) => {
  const calls: unknown[][] = [];
  register(t, { "terminalRuntimes:resizePty": (...args) => calls.push(args) });
  const listener = ipcMain.listened.get("terminalRuntimes:resizePty");

  listener?.(accepted, "runtime-1", 80, 24);
  listener?.(rejected, "runtime-1", 100, 30);

  assert.deepEqual(calls, [["runtime-1", 80, 24]]);
});

test("send の引数の誤りと処理の例外は、返事の代わりに記録する", (t) => {
  const errors = register(t, {
    "terminalRuntimes:resizePty": () => {
      throw new Error("resize failed");
    },
  });
  const listener = ipcMain.listened.get("terminalRuntimes:resizePty");

  listener?.(accepted, "runtime-1", "80", 24);
  listener?.(accepted, "runtime-1", 80, 24);

  assert.deepEqual(
    errors.listErrorNotices().map((notice) => notice.message),
    ["resize failed", "Invalid arguments for terminalRuntimes:resizePty: /1 must be number"],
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
  assert.deepEqual(await listener?.(accepted), { ok: true, data: undefined });

  assert.equal(cleared, true);
});

test("invoke は素の戻り値を ok で包み、想定外の例外は記録して unexpected で返す", async (t) => {
  const errors = register(t, {
    "terminalRuntimes:hasWorkingAgent": () => true,
    "errors:clear": () => {
      throw new Error("boom", { cause: "details" });
    },
  });

  assert.deepEqual(await ipcMain.handled.get("terminalRuntimes:hasWorkingAgent")?.(accepted), {
    ok: true,
    data: true,
  });
  assert.deepEqual(await ipcMain.handled.get("errors:clear")?.(accepted), {
    ok: false,
    error: { kind: "unexpected", message: "boom", detail: "details" },
  });
  assert.equal(errors.listErrorNotices().length, 1);
  assert.equal(errors.listErrorNotices()[0].message, "boom");
  assert.equal(errors.listErrorNotices()[0].detail, "details");
});

test("固有エラーを宣言した invoke は Result をそのまま返し、Error ログには積まない", async (t) => {
  const errors = register(t, {
    "bookmarks:add": () => ({ ok: false, error: { kind: "invalid-url", url: "ftp://x" } }),
  });

  assert.deepEqual(await ipcMain.handled.get("bookmarks:add")?.(accepted, "w1", "ftp://x"), {
    ok: false,
    error: { kind: "invalid-url", url: "ftp://x" },
  });
  assert.equal(errors.listErrorNotices().length, 0);
});

test("契約にない名前の処理は、組み立ての誤りとして登録の時に投げる", () => {
  assert.throws(
    () =>
      registerIpcHandlers(
        { invoke: {}, send: {} },
        { "terminalRuntimes:resizePty": () => {} },
        () => true,
        () => ({ message: "" }),
      ),
    /terminalRuntimes:resizePty is not in the IPC contract/,
  );
});
