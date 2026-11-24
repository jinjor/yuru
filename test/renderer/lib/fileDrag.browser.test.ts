import { expect, test } from "vitest";

import { setFileDownloadDrag } from "../../../src/renderer/lib/fileDrag.ts";

test("setFileDownloadDrag はファイルの file:// URL を DownloadURL に入れる", () => {
  const dataTransfer = new DataTransfer();
  setFileDownloadDrag(dataTransfer, "/Users/me/repo/docs/guide.md", "guide.md");
  expect(dataTransfer.getData("DownloadURL")).toBe(
    "application/octet-stream:guide.md:file:///Users/me/repo/docs/guide.md",
  );
});

test("setFileDownloadDrag は URL として特別な意味を持つ文字と非 ASCII をパーセントエンコードする", () => {
  const dataTransfer = new DataTransfer();
  setFileDownloadDrag(dataTransfer, "/repo/my dir/50% #1?.md", "50% #1?.md");
  expect(dataTransfer.getData("DownloadURL")).toBe(
    "application/octet-stream:50% #1?.md:file:///repo/my%20dir/50%25%20%231%3F.md",
  );

  setFileDownloadDrag(dataTransfer, "/repo/資料.md", "資料.md");
  expect(dataTransfer.getData("DownloadURL")).toBe(
    "application/octet-stream:資料.md:file:///repo/%E8%B3%87%E6%96%99.md",
  );
});

test("setFileDownloadDrag は名前に : を含むファイルを外へ出さない", () => {
  const dataTransfer = new DataTransfer();
  setFileDownloadDrag(dataTransfer, "/repo/a:b.md", "a:b.md");
  expect(dataTransfer.types).not.toContain("DownloadURL");
});
