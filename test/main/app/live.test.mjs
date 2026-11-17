import assert from "node:assert/strict";
import test from "node:test";
import { Live } from "../../../src/main/app/live.ts";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createLive(sources) {
  const sent = [];
  const live = new Live(sources, (subscriptionId, value) => sent.push([subscriptionId, value]));
  return { live, sent };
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

test("フォーカス中だけの topic は、フォーカスが戻ったときにすぐ読み直す", async () => {
  let value = 1;
  const { live, sent } = createLive({
    errors: { load: () => [String(value)], intervalMs: 60_000, whileFocused: true },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  live.setFocused(false);
  value = 2;
  live.setFocused(true);
  await flush();
  live.unsubscribeAll();

  assert.deepEqual(sent, [
    ["s1", ["1"]],
    ["s1", ["2"]],
  ]);
});
