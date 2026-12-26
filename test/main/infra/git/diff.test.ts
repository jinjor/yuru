import assert from "node:assert/strict";
import { test, vi } from "vitest";

vi.mock("../../../../src/main/infra/exec.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/main/infra/exec.ts")>();
  return { ...original, exec: vi.fn(original.exec) };
});

const { exec } = await import("../../../../src/main/infra/exec.ts");
const { loadDiffNumstat, loadRawDiff } = await import("../../../../src/main/infra/git/diff.ts");

test("loadDiffNumstat は path ごとの追加・削除行数を返す", async () => {
  const output = "12\t3\tsrc/app.ts\0" + "0\t0\tsrc/mode-only.sh\0";
  vi.mocked(exec).mockResolvedValueOnce(output);

  assert.deepEqual(
    await loadDiffNumstat("/repo"),
    new Map([
      ["src/app.ts", { added: 12, deleted: 3 }],
      ["src/mode-only.sh", { added: 0, deleted: 0 }],
    ]),
  );
});

test("loadDiffNumstat は空出力で空 Map を返す", async () => {
  vi.mocked(exec).mockResolvedValueOnce("");
  assert.deepEqual(await loadDiffNumstat("/repo"), new Map());
});

test("loadDiffNumstat は rename を移動先 path で返す", async () => {
  const output = "5\t1\t\0old/name.ts\0new/name.ts\0" + "2\t0\tsrc/other.ts\0";
  vi.mocked(exec).mockResolvedValueOnce(output);

  assert.deepEqual(
    await loadDiffNumstat("/repo"),
    new Map([
      ["new/name.ts", { added: 5, deleted: 1 }],
      ["src/other.ts", { added: 2, deleted: 0 }],
    ]),
  );
});

test("loadDiffNumstat は binary file を行数なしとして除く", async () => {
  const output = "-\t-\tassets/icon.png\0" + "1\t0\tsrc/app.ts\0";
  vi.mocked(exec).mockResolvedValueOnce(output);

  assert.deepEqual(
    await loadDiffNumstat("/repo"),
    new Map([["src/app.ts", { added: 1, deleted: 0 }]]),
  );
});

test("loadRawDiff は両側の blob OID と rename 元を返す", async () => {
  const oldOid = "1".repeat(40);
  const newOid = "2".repeat(40);
  const output =
    `:100644 100644 ${oldOid} ${newOid} M\0src/app.ts\0` +
    `:100644 100644 ${oldOid} ${newOid} R100\0old/name.ts\0new/name.ts\0`;
  vi.mocked(exec).mockResolvedValueOnce(output);

  assert.deepEqual(await loadRawDiff("/repo", oldOid, "head"), [
    { status: "M", path: "src/app.ts", srcOid: oldOid, dstOid: newOid },
    {
      status: "R100",
      path: "new/name.ts",
      srcPath: "old/name.ts",
      srcOid: oldOid,
      dstOid: newOid,
    },
  ]);
});
