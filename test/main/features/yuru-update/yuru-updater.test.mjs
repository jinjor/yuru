import assert from "node:assert/strict";
import { test } from "vitest";

import { clearErrorNotices } from "../../../../src/main/errors/center.ts";
import { YuruUpdater } from "../../../../src/main/features/yuru-update/yuru-updater.ts";

function createUpdater(overrides = {}) {
  const pushed = [];
  const recorded = [];
  const quits = [];
  const runner = {
    updateCheckout: async () => ({ ok: true, data: undefined }),
    startAppReplacement: async () => ({ ok: true, data: undefined }),
    ...(overrides.runner ?? {}),
  };
  const yuruUpdater = new YuruUpdater({
    canUpdate: overrides.canUpdate ?? { ok: true },
    runner,
    stateChanged: (state) => pushed.push(state),
    recordError: (error) => recorded.push(error),
    quit: () => quits.push(true),
  });
  return { yuruUpdater, pushed, recorded, quits };
}

test("更新できない app では unavailable のまま何も起動しない", async () => {
  clearErrorNotices();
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
  clearErrorNotices();
  const { yuruUpdater, pushed, quits } = createUpdater();

  await yuruUpdater.start();

  assert.deepEqual(pushed, [{ phase: "updating" }, { phase: "ready" }]);
  assert.deepEqual(quits, []);
});

test("ready から押し直すと、もう一度前半を走らせる", async () => {
  clearErrorNotices();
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
  clearErrorNotices();
  const error = { code: "command_failed", message: "Updating Yuru failed.", detail: "npm ci" };
  const { yuruUpdater, pushed, recorded } = createUpdater({
    runner: {
      updateCheckout: async () => ({ ok: false, error }),
    },
  });

  await yuruUpdater.start();

  assert.deepEqual(pushed, [{ phase: "updating" }, { phase: "idle" }]);
  assert.deepEqual(recorded, [error]);
});

test("ready からの再実行が失敗した時も ready には戻さない", async () => {
  clearErrorNotices();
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
  clearErrorNotices();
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
  clearErrorNotices();
  const order = [];
  const yuruUpdater = new YuruUpdater({
    canUpdate: { ok: true },
    runner: {
      updateCheckout: async () => ({ ok: true, data: undefined }),
      startAppReplacement: async () => {
        order.push("start replacement");
        return { ok: true, data: undefined };
      },
    },
    stateChanged: () => {},
    recordError: () => {},
    quit: () => order.push("quit"),
  });

  await yuruUpdater.start();
  await yuruUpdater.restart();

  assert.deepEqual(order, ["start replacement", "quit"]);
});

test("後半を起動できなければ終了せず、ready のまま押し直せる", async () => {
  clearErrorNotices();
  const error = { code: "command_failed", message: "Yuru could not start the update." };
  let attempts = 0;
  const { yuruUpdater, recorded, quits } = createUpdater({
    runner: {
      startAppReplacement: async () => {
        attempts += 1;
        return attempts === 1 ? { ok: false, error } : { ok: true, data: undefined };
      },
    },
  });

  await yuruUpdater.start();
  await yuruUpdater.restart();

  assert.deepEqual(quits, []);
  assert.deepEqual(recorded, [error]);
  assert.deepEqual(yuruUpdater.getState(), { phase: "ready" });

  await yuruUpdater.restart();
  assert.deepEqual(quits, [true]);
});
