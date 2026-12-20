import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";

const yuruHome = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-layout-test-"));
process.env.YURU_HOME = yuruHome;

const { Layout } = await import("../../../../src/main/services/layout/layout.ts");

afterAll(() => fs.rmSync(yuruHome, { recursive: true, force: true }));

test("Layout は保存したペインの大きさを読み直し、まだ無いか読めない形なら null を返す", () => {
  const layout = new Layout();
  assert.equal(layout.loadLayoutState(), null);

  const state = { sidebarWidth: 300, explorerWidth: 400, codePanelRatio: 0.5 };
  layout.saveLayoutState(state);
  assert.deepEqual(layout.loadLayoutState(), state);

  fs.writeFileSync(path.join(yuruHome, "layout.json"), JSON.stringify({ sidebarWidth: "wide" }));
  assert.equal(layout.loadLayoutState(), null);
});
