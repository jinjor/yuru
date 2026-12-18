import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_SCHEME,
  HtmlPreviewGrants,
  resolveHtmlPreviewEntry,
} from "../../../../src/main/services/preview/html-preview.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yuru-html-preview-"));
}

test("entry HTML は渡された内容を返し、相対 CSS / JavaScript は許可ルートから読む", async (t) => {
  const dir = makeTempDir();
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "mock"));
  fs.writeFileSync(path.join(dir, "mock", "index.html"), "working tree");
  fs.writeFileSync(path.join(dir, "mock", "style.css"), "body { color: red; }");
  fs.writeFileSync(path.join(dir, "mock", "app.js"), "document.body.dataset.loaded = 'yes';");

  const htmlPreviewGrants = new HtmlPreviewGrants();
  htmlPreviewGrants.openChannel("ch-1");
  const token1 = htmlPreviewGrants.beginLoad("ch-1");
  assert.notEqual(token1, null);
  const grant = await htmlPreviewGrants.setForChannel(
    "ch-1",
    token1!,
    dir,
    "mock/index.html",
    "selected diff content",
  );
  assert.ok(grant);

  assert.match(grant.url, new RegExp(`^${HTML_PREVIEW_SCHEME}://`));

  // 同じ内容の再設定では同じ grant を維持する
  const token2 = htmlPreviewGrants.beginLoad("ch-1");
  assert.notEqual(token2, null);
  const same = await htmlPreviewGrants.setForChannel(
    "ch-1",
    token2!,
    dir,
    "mock/index.html",
    "selected diff content",
  );
  assert.deepEqual(same, grant);

  const html = await htmlPreviewGrants.respond(grant.url);
  assert.equal(html.status, 200);
  assert.equal(html.body.toString(), "selected diff content");
  assert.equal(html.headers["Content-Type"], "text/html; charset=utf-8");
  assert.equal(html.headers["Content-Security-Policy"], HTML_PREVIEW_CSP);

  const css = await htmlPreviewGrants.respond(new URL("./style.css", grant.url).toString());
  assert.equal(css.status, 200);
  assert.equal(css.body.toString(), "body { color: red; }");
  assert.equal(css.headers["Content-Type"], "text/css; charset=utf-8");

  const script = await htmlPreviewGrants.respond(new URL("./app.js", grant.url).toString());
  assert.equal(script.status, 200);
  assert.equal(script.body.toString(), "document.body.dataset.loaded = 'yes';");
  assert.equal(script.headers["Content-Type"], "text/javascript; charset=utf-8");
});

test("許可ルートの外へ出る path と symlink は拒否する", async (t) => {
  const dir = makeTempDir();
  const outside = makeTempDir();
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>preview</h1>");
  fs.writeFileSync(path.join(outside, "secret.js"), "secret");
  fs.symlinkSync(path.join(outside, "secret.js"), path.join(dir, "linked.js"));

  const htmlPreviewGrants = new HtmlPreviewGrants();
  htmlPreviewGrants.openChannel("ch-1");
  const loadToken = htmlPreviewGrants.beginLoad("ch-1");
  assert.notEqual(loadToken, null);
  const grant = await htmlPreviewGrants.setForChannel(
    "ch-1",
    loadToken!,
    dir,
    "index.html",
    "<h1>preview</h1>",
  );
  assert.ok(grant);
  const token = new URL(grant.url).hostname;

  const traversal = await htmlPreviewGrants.respond(
    `${HTML_PREVIEW_SCHEME}://${token}/..%2F${path.basename(outside)}%2Fsecret.js`,
  );
  assert.equal(traversal.status, 403);

  const symlink = await htmlPreviewGrants.respond(new URL("./linked.js", grant.url).toString());
  assert.equal(symlink.status, 403);
});

test("channel を閉じると同じ URL は読めない", async (t) => {
  const dir = makeTempDir();
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>preview</h1>");

  const htmlPreviewGrants = new HtmlPreviewGrants();
  htmlPreviewGrants.openChannel("ch-1");
  const loadToken = htmlPreviewGrants.beginLoad("ch-1");
  assert.notEqual(loadToken, null);
  const grant = await htmlPreviewGrants.setForChannel(
    "ch-1",
    loadToken!,
    dir,
    "index.html",
    "<h1>preview</h1>",
  );
  assert.ok(grant);
  assert.equal(htmlPreviewGrants.isActive(grant.url), true);
  assert.equal(htmlPreviewGrants.isActive(new URL("./other.html#heading", grant.url).href), true);
  assert.equal(
    htmlPreviewGrants.isActive(grant.url.replace("yuru-preview-html:", "https:")),
    false,
  );
  assert.equal(htmlPreviewGrants.isActive("not a URL"), false);
  htmlPreviewGrants.closeChannel("ch-1");
  assert.equal(htmlPreviewGrants.isActive(grant.url), false);

  const response = await htmlPreviewGrants.respond(grant.url);
  assert.equal(response.status, 404);
});

test("resolveHtmlPreviewEntry は worktree 内のファイルに worktree ルートを返す", async (t) => {
  const dir = makeTempDir();
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "page.html"), "<html></html>");

  assert.deepEqual(await resolveHtmlPreviewEntry(dir, "page.html"), {
    root: dir,
    path: "page.html",
  });
});

test("resolveHtmlPreviewEntry は worktree 外のファイルに親ディレクトリを root として返す", async (t) => {
  const dir = makeTempDir();
  const outside = makeTempDir();
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  const outsideFile = path.join(outside, "mock.html");
  fs.writeFileSync(outsideFile, "<html></html>");

  assert.deepEqual(await resolveHtmlPreviewEntry(dir, outsideFile), {
    root: outside,
    path: "mock.html",
  });
});

test("resolveHtmlPreviewEntry は開けないパスを null で返す", async (t) => {
  const dir = makeTempDir();
  const outside = makeTempDir();
  t.onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, "pages"));

  assert.equal(await resolveHtmlPreviewEntry(dir, path.join(outside, "missing.html")), null);
  assert.equal(await resolveHtmlPreviewEntry(dir, "pages"), null);
});
