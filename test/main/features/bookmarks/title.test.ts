import assert from "node:assert/strict";
import http from "node:http";
import { test, type TestContext } from "vitest";

import { resolveUrlTitle } from "../../../../src/main/features/bookmarks/title.ts";

// パスごとに決まった本文を返すローカルの HTTP サーバ。
async function serve(
  t: TestContext,
  pages: Record<string, { contentType?: string; body: string }>,
): Promise<(pagePath: string) => string> {
  const server = http.createServer((request, response) => {
    const page = request.url === undefined ? undefined : pages[request.url];
    if (!page) {
      response.statusCode = 404;
      response.end();
      return;
    }
    response.setHeader("content-type", page.contentType ?? "text/html; charset=utf-8");
    response.end(page.body);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  t.onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return (pagePath) => `http://127.0.0.1:${address.port}${pagePath}`;
}

test("title タグの中身を entity 展開して返す", async (t) => {
  const url = await serve(t, {
    "/numeric": {
      body: "<html><head><title>GraphQL: Field &#39;isInMergeQueue&#39; · Issue</title></head></html>",
    },
    "/named": { body: "<title>a &amp; b &lt;tag&gt;</title>" },
    "/upper": { body: "<TITLE>Upper</TITLE>" },
    "/padded": { body: "<title>  padded  </title>" },
  });

  assert.equal(await resolveUrlTitle(url("/numeric")), "GraphQL: Field 'isInMergeQueue' · Issue");
  assert.equal(await resolveUrlTitle(url("/named")), "a & b <tag>");
  assert.equal(await resolveUrlTitle(url("/upper")), "Upper");
  assert.equal(await resolveUrlTitle(url("/padded")), "padded");
});

test("title がない・空、HTML でない、取得に失敗したなら null", async (t) => {
  const url = await serve(t, {
    "/no-title": { body: "<html><head></head></html>" },
    "/blank": { body: "<title>   </title>" },
    "/json": { contentType: "application/json", body: '{"title":"<title>x</title>"}' },
  });

  assert.equal(await resolveUrlTitle(url("/no-title")), null);
  assert.equal(await resolveUrlTitle(url("/blank")), null);
  assert.equal(await resolveUrlTitle(url("/json")), null);
  assert.equal(await resolveUrlTitle(url("/missing")), null);
});
