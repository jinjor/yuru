import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import { PdfPreviewGrants } from "../../../../src/main/services/preview/pdf-preview.ts";

const MAX_PDF_PREVIEW_BYTES = 50 * 1024 * 1024;

async function createGrant(
  pdfPreviewGrants: PdfPreviewGrants,
  channelKey: string,
  file: string,
  contentId = "v1",
) {
  pdfPreviewGrants.openChannel(channelKey);
  const token = pdfPreviewGrants.beginLoad(channelKey);
  assert.notEqual(token, null);
  const outcome = await pdfPreviewGrants.setForChannel(channelKey, token!, file, contentId);
  assert.equal(outcome.kind, "ready");
  return outcome.grant;
}

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "yuru-pdf-preview-"));
  t.onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "selected.pdf");
  await fs.writeFile(file, "%PDF-1.4\nselected");
  return { dir, file };
}

test("選択した版の PDF のみを固定 MIME で返し、隣接ファイル・パス逸脱・別 method を拒否する", async (t) => {
  const { file } = await fixture(t);
  const pdfPreviewGrants = new PdfPreviewGrants();
  const grant = await createGrant(pdfPreviewGrants, "ch-1", file, "v1");
  assert.equal(grant.url.includes(file), false);
  // 同じ contentId ならファイルを読み直さず既存の grant を再利用する
  const reloadToken = pdfPreviewGrants.beginLoad("ch-1");
  assert.notEqual(reloadToken, null);
  assert.deepEqual(await pdfPreviewGrants.setForChannel("ch-1", reloadToken!, file, "v1"), {
    kind: "ready",
    grant,
  });
  await fs.writeFile(file, "new content");
  const response = pdfPreviewGrants.respond(grant.url, "GET");
  assert.equal(await response.text(), "%PDF-1.4\nselected");
  assert.equal(response.headers.get("Content-Type"), "application/pdf");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  for (const relative of [
    "./secret.txt",
    "./entry.html",
    "./%2e%2e%2fsecret.txt",
    "./%2fetc%2fpasswd",
  ]) {
    assert.equal(pdfPreviewGrants.respond(new URL(relative, grant.url).href, "GET").status, 404);
  }
  assert.equal(pdfPreviewGrants.respond(grant.url, "POST").status, 404);
  assert.equal(
    pdfPreviewGrants.respond(grant.url.replace("yuru-preview-pdf:", "https:"), "GET").status,
    404,
  );
});

test("表示終了・再読み込みで許可を解放すると、同じ URL からは読めない", async (t) => {
  const { file } = await fixture(t);
  const pdfPreviewGrants = new PdfPreviewGrants();
  const first = await createGrant(pdfPreviewGrants, "ch-1", file, "v1");
  const second = await createGrant(pdfPreviewGrants, "ch-2", file, "v1");
  assert.equal(pdfPreviewGrants.isActive(first.url), true);
  pdfPreviewGrants.closeChannel("ch-1");
  assert.equal(pdfPreviewGrants.respond(first.url, "GET").status, 404);
  assert.equal(pdfPreviewGrants.respond(second.url, "GET").status, 200);
  pdfPreviewGrants.clear();
  assert.equal(pdfPreviewGrants.respond(second.url, "GET").status, 404);
  pdfPreviewGrants.openChannel("ch-3");
  const pendingToken = pdfPreviewGrants.beginLoad("ch-3");
  assert.notEqual(pendingToken, null);
  const pending = pdfPreviewGrants.setForChannel("ch-3", pendingToken!, file, "v1");
  pdfPreviewGrants.clear();
  assert.deepEqual(await pending, { kind: "unavailable" });
});

test("サイズ上限は開いた実ファイルに適用する", async (t) => {
  const { file } = await fixture(t);
  const pdfPreviewGrants = new PdfPreviewGrants();
  const handle = await fs.open(file, "r+");
  await handle.truncate(MAX_PDF_PREVIEW_BYTES + 1);
  await handle.close();
  pdfPreviewGrants.openChannel("ch-1");
  const token = pdfPreviewGrants.beginLoad("ch-1");
  assert.notEqual(token, null);
  assert.deepEqual(await pdfPreviewGrants.setForChannel("ch-1", token!, file, "v1"), {
    kind: "too-large",
    maxBytes: MAX_PDF_PREVIEW_BYTES,
  });
});

test("読込み前に symlink に差し替えられたファイルは辿らない", async (t) => {
  const { dir, file } = await fixture(t);
  const secret = path.join(dir, "secret.txt");
  await fs.writeFile(secret, "not selected");
  await fs.rm(file);
  await fs.symlink(secret, file);
  const pdfPreviewGrants = new PdfPreviewGrants();
  pdfPreviewGrants.openChannel("ch-1");
  const token = pdfPreviewGrants.beginLoad("ch-1");
  assert.notEqual(token, null);
  await assert.rejects(pdfPreviewGrants.setForChannel("ch-1", token!, file, "v1"), {
    code: "ELOOP",
  });
});
