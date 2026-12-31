import assert from "node:assert/strict";
import { test } from "vitest";
import { getPreviewInfo } from "../../../../src/renderer/components/CodePanel/previewInfo.ts";

test("テキストとして扱うプレビューの差分対応と種別を返す", () => {
  for (const [file, kind, supportsDiff] of [
    ["docs/README.md", "markdown", false],
    ["README.MARKDOWN", "markdown", false],
    ["index.html", "html", false],
    ["docs/page.HTM", "html", false],
    ["assets/logo.SVG", "svg", true],
  ] as const) {
    assert.deepEqual(getPreviewInfo(file), { kind, isBinary: false, supportsDiff });
  }
});

test("画像・音声・動画・PDF の表示方式と差分対応を拡張子から選ぶ", () => {
  for (const [file, kind, supportsDiff] of [
    ["assets/icon.png", "image", true],
    ["assets/Photo.JPG", "image", true],
    ["assets/theme.mp3", "audio", true],
    ["assets/Intro.WAV", "audio", true],
    ["docs/demo.mp4", "video", true],
    ["docs/capture.mov", "video", true],
    ["dir/日本語.PDF", "pdf", false],
    ["/tmp/a.pdf", "pdf", false],
  ] as const) {
    assert.deepEqual(getPreviewInfo(file), { kind, isBinary: true, supportsDiff });
  }
});

test("未知の形式・拡張子なし・dotfile はテキストの表示先に渡す", () => {
  for (const file of [
    "src/index.ts",
    "unknown.bin",
    "Makefile",
    "some.dir/README",
    "dir.pdf/file",
    ".png",
    ".mp3",
    ".pdf",
    ".md",
    "dir/.html",
    "md",
    "document.pdf.html.bak",
    "file.constructor",
    "file.__proto__",
    "dir/",
  ]) {
    assert.deepEqual(getPreviewInfo(file), { kind: null, isBinary: false, supportsDiff: false });
  }
});
