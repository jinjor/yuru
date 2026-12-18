import { afterEach, expect, test, vi } from "vitest";
import type { InvokeName, YuruBridge } from "../../../src/shared/ipc.ts";

const originalYuruDescriptor = Object.getOwnPropertyDescriptor(window, "yuru");

function installBridge(invokeImpl: (name: InvokeName) => Promise<unknown>): void {
  Object.defineProperty(window, "yuru", {
    configurable: true,
    value: {
      invoke: invokeImpl as YuruBridge["invoke"],
      send: vi.fn(),
      on: vi.fn(() => () => {}),
    } satisfies YuruBridge,
  });
}

afterEach(() => {
  if (originalYuruDescriptor) {
    Object.defineProperty(window, "yuru", originalYuruDescriptor);
  } else {
    Reflect.deleteProperty(window, "yuru");
  }
});

test("watch は live:subscribe が失敗したときに failed を通知する", async () => {
  const { watch } = await import("../../../src/renderer/lib/ipc.ts");
  installBridge(async (name) => {
    if (name === "live:subscribe") {
      return {
        ok: false,
        error: { kind: "unexpected", message: "EMFILE" },
      };
    }
    return { ok: true, data: undefined };
  });

  const events: unknown[] = [];
  const handle = watch("errors", [], (event) => {
    events.push(event);
  });
  await Promise.resolve();
  await Promise.resolve();

  expect(events).toEqual([{ kind: "failed" }]);
  handle.stop();
});

test("watch は stop 後に live:subscribe が失敗しても failed を通知しない", async () => {
  const { watch } = await import("../../../src/renderer/lib/ipc.ts");
  let resolveSubscribe: () => void = () => {};
  installBridge((name) => {
    if (name === "live:subscribe") {
      return new Promise((resolve) => {
        resolveSubscribe = () => {
          resolve({
            ok: false,
            error: { kind: "unexpected", message: "EMFILE" },
          });
        };
      });
    }
    return Promise.resolve({ ok: true, data: undefined });
  });

  const events: unknown[] = [];
  const handle = watch("errors", [], (event) => {
    events.push(event);
  });
  handle.stop();
  resolveSubscribe();
  await Promise.resolve();
  await Promise.resolve();

  expect(events).toEqual([]);
});
