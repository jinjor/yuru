import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { YuruUpdate } from "../../../../src/main/services/yuru-update/yuru-update.ts";
import { Errors } from "../../../../src/main/services/errors/index.ts";
import {
  createYuruUpdateRunner,
  type YuruUpdateRunner,
} from "../../../../src/main/services/yuru-update/runner.ts";
import { canUpdateYuru } from "../../../../src/main/services/yuru-update/can-update.ts";
import type { YuruUpdateState } from "../../../../src/shared/yuru-update.ts";

// 更新の実行は偽物にする。本物はビルド済みの app をダウンロードし、Yuru.app を差し替える。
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
  const errors = new Errors({ onNoticesChanged: () => {} });
  const quits: boolean[] = [];
  const runner: YuruUpdateRunner = {
    downloadApp: async () => ({ ok: true, data: undefined }),
    startAppReplacement: async () => ({ ok: true, data: undefined }),
    ...(overrides.runner ?? {}),
  };
  vi.mocked(createYuruUpdateRunner).mockReturnValue(runner);
  vi.mocked(canUpdateYuru).mockReturnValue(overrides.canUpdate ?? { ok: true });
  const yuruUpdate = new YuruUpdate(
    {
      runningApp,
      cliPath: "/Yuru.app/Contents/Resources/app/scripts/yuru-cli/index.mjs",
      onStateChanged: (state) => pushed.push(state),
      quit: () => quits.push(true),
    },
    { errors },
  );
  // error center に残った記録。
  const recorded = () =>
    errors
      .listErrorNotices()
      .map(({ severity, message, detail }) => ({ severity, message, detail }));
  return { yuruUpdate, pushed, recorded, quits };
}

test("更新できない app では unavailable のまま何も起動しない", async () => {
  let started = false;
  const { yuruUpdate, pushed } = createUpdater({
    canUpdate: { ok: false, reason: "development build" },
    runner: {
      downloadApp: async () => {
        started = true;
        return { ok: true, data: undefined };
      },
    },
  });

  assert.deepEqual(yuruUpdate.getState(), { phase: "unavailable", reason: "development build" });
  await yuruUpdate.startUpdate();
  assert.equal(started, false);
  assert.deepEqual(pushed, []);
});

test("前半が成功すると ready で止まり、再起動は押されるまで行わない", async () => {
  const { yuruUpdate, pushed, quits } = createUpdater();

  await yuruUpdate.startUpdate();

  assert.deepEqual(pushed, [{ phase: "updating" }, { phase: "ready" }]);
  assert.deepEqual(quits, []);
});

test("ready から押し直すと、もう一度前半を走らせる", async () => {
  let runs = 0;
  const { yuruUpdate, pushed } = createUpdater({
    runner: {
      downloadApp: async () => {
        runs += 1;
        return { ok: true, data: undefined };
      },
    },
  });

  await yuruUpdate.startUpdate();
  await yuruUpdate.startUpdate();

  assert.equal(runs, 2);
  assert.deepEqual(pushed, [
    { phase: "updating" },
    { phase: "ready" },
    { phase: "updating" },
    { phase: "ready" },
  ]);
});

test("前半が失敗したら ready にせず、失敗を記録する", async () => {
  const { yuruUpdate, pushed, recorded } = createUpdater({
    runner: {
      downloadApp: async () => ({ ok: false, error: { detail: "curl" } }),
    },
  });

  await yuruUpdate.startUpdate();

  assert.deepEqual(pushed, [{ phase: "updating" }, { phase: "idle" }]);
  assert.deepEqual(recorded(), [
    { severity: "error", message: "Updating Yuru failed.", detail: "curl" },
  ]);
});

test("ready からの再実行が失敗した時も ready には戻さない", async () => {
  let runs = 0;
  const { yuruUpdate } = createUpdater({
    runner: {
      downloadApp: async () => {
        runs += 1;
        return runs === 1
          ? { ok: true, data: undefined }
          : { ok: false, error: { detail: undefined } };
      },
    },
  });

  await yuruUpdate.startUpdate();
  await yuruUpdate.startUpdate();

  assert.deepEqual(yuruUpdate.getState(), { phase: "idle" });
});

test("ready でなければ再起動しない", async () => {
  let replacements = 0;
  const { yuruUpdate, quits } = createUpdater({
    runner: {
      startAppReplacement: async () => {
        replacements += 1;
        return { ok: true, data: undefined };
      },
    },
  });

  await yuruUpdate.restartToApplyUpdate();

  assert.equal(replacements, 0);
  assert.deepEqual(quits, []);
});

test("再起動は後半を起動してから終了する", async () => {
  const order: string[] = [];
  vi.mocked(createYuruUpdateRunner).mockReturnValue({
    downloadApp: async () => ({ ok: true, data: undefined }),
    startAppReplacement: async () => {
      order.push("start replacement");
      return { ok: true, data: undefined };
    },
  });
  vi.mocked(canUpdateYuru).mockReturnValue({ ok: true });
  const yuruUpdate = new YuruUpdate(
    {
      runningApp,
      cliPath: "/Yuru.app/Contents/Resources/app/scripts/yuru-cli/index.mjs",
      onStateChanged: () => {},
      quit: () => order.push("quit"),
    },
    { errors: new Errors({ onNoticesChanged: () => {} }) },
  );

  await yuruUpdate.startUpdate();
  await yuruUpdate.restartToApplyUpdate();

  assert.deepEqual(order, ["start replacement", "quit"]);
});

test("後半を起動できなければ終了せず、ready のまま押し直せる", async () => {
  let attempts = 0;
  const { yuruUpdate, recorded, quits } = createUpdater({
    runner: {
      startAppReplacement: async () => {
        attempts += 1;
        return attempts === 1
          ? { ok: false as const, error: { detail: undefined } }
          : { ok: true as const, data: undefined };
      },
    },
  });

  await yuruUpdate.startUpdate();
  await yuruUpdate.restartToApplyUpdate();

  assert.deepEqual(quits, []);
  assert.deepEqual(recorded(), [
    { severity: "error", message: "Yuru could not start the update.", detail: undefined },
  ]);
  assert.deepEqual(yuruUpdate.getState(), { phase: "ready" });

  await yuruUpdate.restartToApplyUpdate();
  assert.deepEqual(quits, [true]);
});
