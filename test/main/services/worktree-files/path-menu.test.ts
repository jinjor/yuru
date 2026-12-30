import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import { buildPathMenuItems } from "../../../../src/main/services/worktree-files/path-menu.ts";
import { copyText } from "../../../../src/main/infra/electron/clipboard.ts";
import { revealInFileManager } from "../../../../src/main/infra/electron/file-manager.ts";
import type { MenuItem } from "../../../../src/main/infra/electron/menu.ts";

// クリップボードとファイルマネージャーには触らず、呼ばれたことだけを見る。
vi.mock("../../../../src/main/infra/electron/clipboard.ts", () => ({ copyText: vi.fn() }));
vi.mock("../../../../src/main/infra/electron/file-manager.ts", () => ({
  revealInFileManager: vi.fn(),
}));

function labels(items: MenuItem[]): string[] {
  return items.map((item) => ("label" in item ? (item.label ?? "") : "---"));
}

// 最後の項目は、ファイルマネージャーでの表示。呼び名は OS ごとに違う。
function revealItem(items: MenuItem[]): { enabled: boolean | undefined; click: () => void } {
  const item = items.at(-1);
  assert.ok(item && "click" in item && item.click);
  return { enabled: item.enabled, click: item.click };
}

function click(items: MenuItem[], label: string): void {
  const item = items.find((candidate) => "label" in candidate && candidate.label === label);
  assert.ok(item && "click" in item && item.click);
  item.click();
}

test("worktree 内のファイルは、相対パスと絶対パスのコピーと、ファイルマネージャーでの表示を出す", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-path-menu-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const absolutePath = path.join(dir, "a.txt");
  fs.writeFileSync(absolutePath, "");

  const items = buildPathMenuItems(absolutePath, "a.txt");
  click(items, "Copy Relative Path");
  click(items, "Copy Absolute Path");
  revealItem(items).click();

  assert.deepEqual(labels(items).slice(0, 3), ["Copy Relative Path", "Copy Absolute Path", "---"]);
  assert.deepEqual(vi.mocked(copyText).mock.calls, [["a.txt"], [absolutePath]]);
  assert.equal(revealItem(items).enabled, true);
  assert.deepEqual(vi.mocked(revealInFileManager).mock.calls, [[absolutePath]]);
});

test("worktree 外のファイルには、相対パスのコピーを出さない", () => {
  const items = buildPathMenuItems("/outside/a.txt", null);

  assert.deepEqual(labels(items).slice(0, 2), ["Copy Absolute Path", "---"]);
});

test("実体のないパスは、ファイルマネージャーでの表示を無効にする", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-path-menu-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));

  const items = buildPathMenuItems(path.join(dir, "deleted.txt"), "deleted.txt");

  assert.equal(revealItem(items).enabled, false);
});
