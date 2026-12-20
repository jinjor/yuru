import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-bookmarks-store-"));
process.env.YURU_HOME = path.join(testRoot, "yuru-home");

const {
  addBookmarks,
  addImageBookmark,
  loadAllBookmarks,
  loadBookmarks,
  removeBookmark,
  removeBookmarks,
  updateBookmarkTitle,
} = await import("../../../../src/main/services/bookmarks/store.ts");
const { saveBookmarkImage } = await import("../../../../src/main/services/bookmarks/image.ts");

const topicId = "topic-a";
const otherTopicId = "topic-b";

// 保存した画像の file:// URL。保存できなければテストを落とす。
function saveImage(dataUrl: string): string {
  const url = saveBookmarkImage(dataUrl);
  assert.ok(url);
  return url;
}
const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64");

// URL をそのまま仮の title にしたリンクのブックマーク。
function links(...urls: string[]) {
  return urls.map((url) => ({ url, title: url }));
}

function cleanBookmarks() {
  removeBookmarks(topicId);
  removeBookmarks(otherTopicId);
}

test("addBookmarks は追加順で保持する", () => {
  cleanBookmarks();
  const added = addBookmarks(topicId, links("https://example.com/a", "https://example.com/b"));
  assert.equal(added.length, 2);
  assert.equal(added[0].title, "https://example.com/a");

  assert.deepEqual(
    loadBookmarks(topicId).map((bookmark) => bookmark.url),
    ["https://example.com/a", "https://example.com/b"],
  );
});

test("addBookmarks は URL が完全一致するものを追加しない", () => {
  cleanBookmarks();
  addBookmarks(topicId, links("https://example.com/a"));
  const added = addBookmarks(
    topicId,
    links("https://example.com/a", "https://example.com/a", "https://example.com/b"),
  );
  assert.deepEqual(
    added.map((bookmark) => bookmark.url),
    ["https://example.com/b"],
  );
  // クエリ違いは正規化せず別ブックマークとして扱う
  assert.equal(addBookmarks(topicId, links("https://example.com/a?x=1")).length, 1);
});

test("addBookmarks は file の kind を残す", () => {
  cleanBookmarks();
  addBookmarks(topicId, [{ url: "/tmp/notes.md", title: "notes.md", kind: "file" }]);
  assert.deepEqual(loadBookmarks(topicId), [
    { url: "/tmp/notes.md", title: "notes.md", kind: "file" },
  ]);
});

test("addBookmarks は topic ごとに独立して記録する", () => {
  cleanBookmarks();
  addBookmarks(topicId, links("https://example.com/a"));
  const added = addBookmarks(otherTopicId, links("https://example.com/a"));
  assert.equal(added.length, 1);
  assert.equal(loadBookmarks(otherTopicId).length, 1);
});

test("removeBookmark は指定した URL だけ消し、空になった topic の項目は残さない", () => {
  cleanBookmarks();
  const added = addBookmarks(topicId, links("https://example.com/a"));
  removeBookmark(topicId, added[0].url);
  assert.deepEqual(loadBookmarks(topicId), []);

  const store = JSON.parse(
    fs.readFileSync(path.join(testRoot, "yuru-home", "topic-bookmarks.json"), "utf8"),
  );
  assert.equal(store.topics[topicId], undefined);

  // 存在しない URL / topic の削除は何もしない
  assert.equal(removeBookmark(topicId, "https://example.com/missing"), null);
  assert.deepEqual(removeBookmarks("never-registered"), []);
});

test("updateBookmarkTitle は title だけを置き換える", () => {
  cleanBookmarks();
  const added = addBookmarks(topicId, links("https://example.com/a"));
  assert.equal(updateBookmarkTitle(topicId, added[0].url, "Example A"), true);
  const bookmark = loadBookmarks(topicId)[0];
  assert.equal(bookmark.title, "Example A");
  assert.equal(bookmark.url, "https://example.com/a");

  // 既に消えた bookmark の更新は false
  assert.equal(updateBookmarkTitle(topicId, "https://example.com/missing", "x"), false);
  // 同じ title への更新は書き込まない
  assert.equal(updateBookmarkTitle(topicId, added[0].url, "Example A"), false);
});

test("loadAllBookmarks は全 topic のブックマークを 1 度で返す", () => {
  cleanBookmarks();
  addBookmarks(topicId, links("https://example.com/a"));
  addBookmarks(otherTopicId, links("https://example.com/b"));

  const all = loadAllBookmarks();
  assert.deepEqual(
    all.get(topicId)?.map(({ url }) => url),
    ["https://example.com/a"],
  );
  assert.deepEqual(
    all.get(otherTopicId)?.map(({ url }) => url),
    ["https://example.com/b"],
  );
});

test("addImageBookmark は kind: image で末尾に足し、同じ画像でも別の件にする", () => {
  cleanBookmarks();
  addBookmarks(topicId, links("https://example.com/a"));
  addImageBookmark(topicId, saveImage(`data:image/png;base64,${pngBase64}`), "Pasted image");
  addImageBookmark(topicId, saveImage(`data:image/png;base64,${pngBase64}`), "Pasted image");

  const bookmarks = loadBookmarks(topicId);
  assert.deepEqual(
    bookmarks.map((bookmark) => bookmark.kind),
    [undefined, "image", "image"],
  );
  assert.equal(bookmarks[1].title, "Pasted image");
});

// 実体ファイルの後始末は呼び出し側 (service) が行うので、store は消した Bookmark を返すだけ。
test("removeBookmark は消した Bookmark を返し、画像の実体には触らない", () => {
  cleanBookmarks();
  const imageUrl = saveImage(`data:image/png;base64,${pngBase64}`);
  addImageBookmark(topicId, imageUrl, "Pasted image");

  const removed = removeBookmark(topicId, imageUrl);
  assert.ok(removed);
  assert.equal(removed.kind, "image");
  assert.equal(removed.url, imageUrl);
  assert.deepEqual(loadBookmarks(topicId), []);
  assert.equal(fs.existsSync(fileURLToPath(imageUrl)), true);
});

test("removeBookmarks は topic のブックマークをすべて消して返し、他の topic は残す", () => {
  cleanBookmarks();
  const imageUrl = saveImage(`data:image/png;base64,${pngBase64}`);
  addBookmarks(topicId, links("https://example.com/a"));
  addImageBookmark(topicId, imageUrl, "Pasted image");
  addBookmarks(otherTopicId, links("https://example.com/b"));

  const removed = removeBookmarks(topicId);
  assert.deepEqual(
    removed.map((bookmark) => bookmark.url),
    ["https://example.com/a", imageUrl],
  );
  assert.deepEqual(loadBookmarks(topicId), []);
  assert.equal(loadBookmarks(otherTopicId).length, 1);
});
