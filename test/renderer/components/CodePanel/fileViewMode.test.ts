import assert from "node:assert/strict";
import { test } from "vitest";
import { getDefaultFileViewMode } from "../../../../src/renderer/components/CodePanel/fileViewMode.ts";
import { getPreviewInfo } from "../../../../src/renderer/components/CodePanel/previewInfo.ts";

test("差分があるときは preview-diff → text-diff → preview → text の順に既定モードを選ぶ", () => {
  // preview-diff 対応 (テキストありの SVG も含む)
  assert.equal(getDefaultFileViewMode(getPreviewInfo("logo.svg"), true), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("icon.png"), true), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("theme.mp3"), true), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("demo.mp4"), true), "preview");

  // preview は diff 非対応だがテキストあり → text-diff (view)
  assert.equal(getDefaultFileViewMode(getPreviewInfo("README.md"), true), "view");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("index.html"), true), "view");

  // preview は diff 非対応かつバイナリ → preview
  assert.equal(getDefaultFileViewMode(getPreviewInfo("spec.pdf"), true), "preview");

  // preview なし → view
  assert.equal(getDefaultFileViewMode(getPreviewInfo("src/app.ts"), true), "view");
  assert.equal(
    getDefaultFileViewMode({ kind: null, isBinary: true, supportsDiff: false }, true),
    "view",
  );
});

test("差分がないときは preview → text の順に既定モードを選ぶ", () => {
  assert.equal(getDefaultFileViewMode(getPreviewInfo("logo.svg"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("icon.png"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("theme.mp3"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("demo.mp4"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("README.md"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("index.html"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("spec.pdf"), false), "preview");
  assert.equal(getDefaultFileViewMode(getPreviewInfo("src/app.ts"), false), "view");
  assert.equal(
    getDefaultFileViewMode({ kind: null, isBinary: true, supportsDiff: false }, false),
    "view",
  );
});
