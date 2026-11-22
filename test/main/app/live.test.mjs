import assert from "node:assert/strict";
import test from "node:test";
import { Live } from "../../../src/main/app/live.ts";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createLive(sources, { refreshOnReturn = true } = {}) {
  const sent = [];
  const live = new Live(sources, (subscriptionId, value) => sent.push([subscriptionId, value]), {
    refreshOnReturn,
  });
  return { live, sent };
}

function sentValues(sent) {
  return sent.map(([, value]) => value);
}

test("購読を始めると今の値を送り、値が変わったときだけ送り直す", async () => {
  let notices = ["a"];
  const { live, sent } = createLive({ errors: { load: () => notices } });

  live.subscribe("s1", "errors", []);
  await flush();
  live.invalidate("errors");
  await flush();
  notices = ["a", "b"];
  live.invalidate("errors");
  await flush();

  assert.deepEqual(sent, [
    ["s1", ["a"]],
    ["s1", ["a", "b"]],
  ]);
});

test("購読をやめた後は送らない", async () => {
  let notices = ["a"];
  const { live, sent } = createLive({ errors: { load: () => notices } });

  live.subscribe("s1", "errors", []);
  await flush();
  live.unsubscribe("s1");
  notices = ["b"];
  live.invalidate("errors");
  await flush();

  assert.deepEqual(sent, [["s1", ["a"]]]);
});

test("間隔ごとの読み直しは画面が見えている間だけ行い、見えるようになったらすぐ読み直す", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let value = 1;
  const { live, sent } = createLive({
    errors: { load: () => [String(value)], poll: { intervalMs: 3000 } },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  live.updateWindow({ visible: false }, true);
  value = 2;
  t.mock.timers.tick(3000);
  await flush();
  assert.deepEqual(sentValues(sent), [["1"]]);

  live.updateWindow({ visible: true }, true);
  await flush();
  live.unsubscribeAll();
  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("whileFocused なら、フォーカスがある間だけ間隔ごとに読み直す", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let value = 1;
  const { live, sent } = createLive(
    { errors: { load: () => [String(value)], poll: { intervalMs: 3000, whileFocused: true } } },
    { refreshOnReturn: false },
  );

  live.subscribe("s1", "errors", []);
  await flush();
  live.updateWindow({ focused: false }, false);
  value = 2;
  t.mock.timers.tick(3000);
  await flush();
  // すぐに読み直す設定ではないので、フォーカスが戻っても次の予約を待つ。
  live.updateWindow({ focused: true }, true);
  await flush();
  assert.deepEqual(sentValues(sent), [["1"]]);

  t.mock.timers.tick(3000);
  await flush();
  live.unsubscribeAll();
  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("次の読み直しまでは、間隔と前回かかった時間の長い方だけ待つ", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let calls = 0;
  const { live } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return new Promise((resolve) => setTimeout(() => resolve([String(calls)]), 5000));
      },
      poll: { intervalMs: 3000 },
    },
  });

  live.subscribe("s1", "errors", []);
  t.mock.timers.tick(5000);
  await flush();
  t.mock.timers.tick(4999);
  await flush();
  assert.equal(calls, 1);

  t.mock.timers.tick(1);
  await flush();
  live.unsubscribeAll();
  assert.equal(calls, 2);
});

test("enabled が false を返す購読は、最初の 1 回だけ読む", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let calls = 0;
  const { live } = createLive({
    "usage:planUsages": {
      load: () => {
        calls += 1;
        return [];
      },
      poll: { intervalMs: 3000, enabled: () => false },
    },
  });

  live.subscribe("s1", "usage:planUsages", []);
  t.mock.timers.tick(9000);
  await flush();

  assert.equal(calls, 1);
});
