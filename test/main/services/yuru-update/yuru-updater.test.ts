import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { YuruUpdater } from "../../../../src/main/services/yuru-update/yuru-updater.ts";
import { Errors } from "../../../../src/main/services/errors/index.ts";
import {
  createYuruUpdateRunner,
  type YuruUpdateRunner,
} from "../../../../src/main/services/yuru-update/runner.ts";
import { canUpdateYuru } from "../../../../src/main/services/yuru-update/can-update.ts";
import { Agents } from "../../../../src/main/services/agents/index.ts";
import type { AppError } from "../../../../src/main/services/errors/app-error.ts";
import type { YuruUpdateState } from "../../../../src/shared/yuru-update.ts";

// 更新の実行は偽物にする。本物は Yuru の checkout を更新し、Yuru.app を差し替える。
vi.mock("../../../../src/main/services/yuru-update/runner.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  createYuruUpdateRunner: vi.fn(),
}));

// 更新できるかどうかは、いま動いている Yuru と ~/Applications の Yuru.app を見て決まる。
// テストではその答えを直接決める。
vi.mock("../../../../src/main/services/yuru-update/can-update.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  canUpdateYuru: vi.fn(),
}));

const runningApp = {
  platform: "darwin",
  packaged: true,
  appPath: "/Yuru.app/Contents/Resources/app",
};

type CanUpdateYuru = ReturnType<typeof canUpdateYuru>;

function createUpdater(
  overrides: { runner?: Partial<YuruUpdateRunner>; canUpdate?: CanUpdateYuru } = {},
) {
  const pushed: YuruUpdateState[] = [];
  const errors = new Errors({ noticesChanged: () => {} });
  const quits: boolean[] = [];
  const runner: YuruUpdateRunner = {
    updateCheckout: async () => ({ ok: true, data: undefined }),
    startAppReplacement: async () => ({ ok: true, data: undefined }),
    ...(overrides.runner ?? {}),
  };
  vi.mocked(createYuruUpdateRunner).mockReturnValue(runner);
  vi.mocked(canUpdateYuru).mockReturnValue(overrides.canUpdate ?? { ok: true });
  const yuruUpdater = new YuruUpdater(
    {
      runningApp,
      stateChanged: (state) => pushed.push(state),
      quit: () => quits.push(true),
    },
    { errors, agents: new Agents() },
  );
  // error center に残った記録。
  const recorded = () =>
    errors
      .listErrorNotices()
      .map(({ severity, message, detail }) => ({ severity, message, detail }));
  return { yuruUpdater, pushed, recorded, quits };
}

test("更新できない app では unavailable のまま何も起動しない", async () => {
  let started = false;
  const { yuruUpdater, pushed } = createUpdater({
    canUpdate: { ok: false, reason: "development build" },
    runner: {
      updateCheckout: async () => {
        started = true;
        return { ok: true, data: undefined };
      },
    },
  });

  assert.deepEqual(yuruUpdater.getState(), { phase: "unavailable", reason: "development build" });
  await yuruUpdater.start();
  assert.equal(started, false);
  assert.deepEqual(pushed, []);
});

test("前半が成功すると ready で止まり、再起動は押されるまで行わない", async () => {
  const { yuruUpdater, pushed, quits } = createUpdater();

  await yuruUpdater.start();

  assert.deepEqual(pushed, [{ phase: "updating" }, { phase: "ready" }]);
  assert.deepEqual(quits, []);
});

test("ready から押し直すと、もう一度前半を走らせる", async () => {
  let runs = 0;
  const { yuruUpdater, pushed } = createUpdater({
    runner: {
      updateCheckout: async () => {
        runs += 1;
        return { ok: true, data: undefined };
      },
    },
  });

  await yuruUpdater.start();
  await yuruUpdater.start();

  assert.equal(runs, 2);
  assert.deepEqual(pushed, [
    { phase: "updating" },
    { phase: "ready" },
    { phase: "updating" },
    { phase: "ready" },
  ]);
});

test("前半が失敗したら ready にせず、失敗を記録する", async () => {
  const error: AppError = {
    code: "command_failed",
    message: "Updating Yuru failed.",
    detail: "npm ci",
  };
  const { yuruUpdater, pushed, recorded } = createUpdater({
    runner: {
      updateCheckout: async () => ({ ok: false, error }),
    },
  });

  await yuruUpdater.start();

  assert.deepEqual(pushed, [{ phase: "updating" }, { phase: "idle" }]);
  assert.deepEqual(recorded(), [
    { severity: "error", message: "Updating Yuru failed.", detail: "npm ci" },
  ]);
});

test("ready からの再実行が失敗した時も ready には戻さない", async () => {
  let runs = 0;
  const { yuruUpdater } = createUpdater({
    runner: {
      updateCheckout: async () => {
        runs += 1;
        return runs === 1
          ? { ok: true, data: undefined }
          : { ok: false, error: { code: "command_failed", message: "Updating Yuru failed." } };
      },
    },
  });

  await yuruUpdater.start();
  await yuruUpdater.start();

  assert.deepEqual(yuruUpdater.getState(), { phase: "idle" });
});

test("ready でなければ再起動しない", async () => {
  let replacements = 0;
  const { yuruUpdater, quits } = createUpdater({
    runner: {
      startAppReplacement: async () => {
        replacements += 1;
        return { ok: true, data: undefined };
      },
    },
  });

  await yuruUpdater.restart();

  assert.equal(replacements, 0);
  assert.deepEqual(quits, []);
});

test("再起動は後半を起動してから終了する", async () => {
  const order: string[] = [];
  vi.mocked(createYuruUpdateRunner).mockReturnValue({
    updateCheckout: async () => ({ ok: true, data: undefined }),
    startAppReplacement: async () => {
      order.push("start replacement");
      return { ok: true, data: undefined };
    },
  });
  vi.mocked(canUpdateYuru).mockReturnValue({ ok: true });
  const yuruUpdater = new YuruUpdater(
    {
      runningApp,
      stateChanged: () => {},
      quit: () => order.push("quit"),
    },
    { errors: new Errors({ noticesChanged: () => {} }), agents: new Agents() },
  );

  await yuruUpdater.start();
  await yuruUpdater.restart();

  assert.deepEqual(order, ["start replacement", "quit"]);
});

test("後半を起動できなければ終了せず、ready のまま押し直せる", async () => {
  const error: AppError = { code: "command_failed", message: "Yuru could not start the update." };
  let attempts = 0;
  const { yuruUpdater, recorded, quits } = createUpdater({
    runner: {
      startAppReplacement: async () => {
        attempts += 1;
        return attempts === 1
          ? { ok: false as const, error }
          : { ok: true as const, data: undefined };
      },
    },
  });

  await yuruUpdater.start();
  await yuruUpdater.restart();

  assert.deepEqual(quits, []);
  assert.deepEqual(recorded(), [
    { severity: "error", message: "Yuru could not start the update.", detail: undefined },
  ]);
  assert.deepEqual(yuruUpdater.getState(), { phase: "ready" });

  await yuruUpdater.restart();
  assert.deepEqual(quits, [true]);
});
